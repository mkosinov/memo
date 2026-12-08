"""#611 Task 3 (RED) — client login personas: shared-account re-entry.

The RED scenarios for «клиентский вход — повторное использование User,
тихий пропуск, привязка карточек» (Task 3 of the shared-account plan).
No production code exists for them yet — the tests pin the TARGET
contract, and today they fail for the documented pre-Task-3 reasons:

- the request-side skip predicate
  (:func:`src.usecases.otp_login.phone_unavailable_for_client_login`)
  still reads ``role != "client" or not is_active`` — after Task 1
  client-only users carry ``role = NULL``, so EVERY user phone (staff
  and client-only) is silently skipped today → tests A/B/D/E/I/J fail
  at the request step (no ``dev_code`` / no counter bump);
- the verify-side account flow still constructs
  ``User(..., client_id=...)`` — the column left ``users`` in Task 1 →
  ``TypeError`` (HTTP 500) on every successful-verify path → tests E/G/H
  fail there;
- the router surfaces ``dev_code`` for ANY working transport
  (``router.py`` has no ``dev_code_enabled()`` gate) → test C's
  envelope part fails for the unknown phone (code leak), and its timing
  part fails because a staff phone takes the cheap skip path.

Guards (GREEN today, must stay green): F (inactive skip), and the
401-unified failure shape checked inside H before the RED step.

Task 3.2 will fix the predicate/flow; Task 3.3 the card binding and the
concurrent-confirm corridor. Names are FIXED by the plan.

Spec: #611 expand revision («одна учётка — две персоны»)
Domain rules: docs/domain-rules/auth.md, docs/domain-rules/clients.md
"""

from __future__ import annotations

import asyncio
import statistics
import time
import uuid as uuid_mod
from datetime import datetime

import pytest

from src.errors import ErrorCode
from tests.conftest import insert_user, query_db, query_db_params

pytestmark = pytest.mark.api

REQUEST_URL = "/api/v1/auth/otp/request"
VERIFY_URL = "/api/v1/auth/otp/verify"

SET_COOKIE = "set-cookie"


# ─── fixtures / helpers ────────────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def _clear_otp_counters():
    """Isolate the module-level in-memory counter stores between tests."""
    from src.auth import service as service_module

    service_module._FAILURE_COUNTERS.clear()
    service_module._OTP_PHONES_PER_IP.clear()
    yield
    service_module._FAILURE_COUNTERS.clear()
    service_module._OTP_PHONES_PER_IP.clear()


@pytest.fixture
def dev_transport(monkeypatch):
    """The dev transport: exact ``ENV == "development"`` + ``OTP_TRANSPORT=dev``.

    Tests run with the settings default ``ENV=development``; the fixture
    pins BOTH knobs explicitly so the precondition is visible and stable.
    """
    from src.core.config import settings

    monkeypatch.setattr(settings, "ENV", "development")
    monkeypatch.setattr(settings, "OTP_TRANSPORT", "dev")


class _RecordingTransport:
    """A non-dev transport: async ``send`` that records its calls.

    Delivers like a production channel would, but surfaces NO ``dev_code``
    — the request envelope must stay ``{}`` regardless of the transport
    that handled the send.
    """

    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []

    async def send(self, phone: str, code: str) -> None:
        self.sent.append((phone, code))


@pytest.fixture
def stub_transport(monkeypatch):
    """Patch the transport seam in ``request_otp_code`` to the recorder.

    The usecase resolves its transport through the module-global
    ``get_otp_transport`` (imported into ``src.usecases.otp_login``) —
    patching THAT binding routes real sends through the stub while the
    settings stay non-dev.
    """
    import src.usecases.otp_login as otp_login_module

    stub = _RecordingTransport()
    monkeypatch.setattr(otp_login_module, "get_otp_transport", lambda: stub)
    return stub


def _request(client, phone: str):
    return client.post(REQUEST_URL, json={"phone": phone})


def _verify(client, phone: str, code: str):
    return client.post(VERIFY_URL, json={"phone": phone, "code": code})


def _dev_code(client, phone: str) -> str:
    resp = _request(client, phone)
    assert resp.status_code == 202, resp.text
    code = resp.json().get("dev_code")
    assert code, f"dev transport must surface dev_code: {resp.text}"
    return code


def _otp_rows(phone: str) -> list[dict]:
    return query_db(f"SELECT * FROM otp_codes WHERE phone = '{phone}'")


def _client_rows(phone: str) -> list[dict]:
    return query_db(
        f"SELECT * FROM clients WHERE phone = '{phone}' ORDER BY created_at, id"
    )


def _user_row(phone: str):
    rows = query_db(f"SELECT * FROM users WHERE phone = '{phone}'")
    return rows[0] if rows else None


def _insert_card(
    phone: str,
    name: str = "Гость",
    user_id: str | None = None,
    created_at: str | None = None,
) -> str:
    """Raw SQL client card; ``created_at`` settable to control ordering."""
    card_id = f"card-{uuid_mod.uuid4().hex[:12]}"
    if created_at is None:
        query_db_params(
            "INSERT INTO clients (id, name, phone, user_id, is_active, "
            "created_at, updated_at) "
            "VALUES (:id, :name, :phone, :user_id, 1, "
            "datetime('now'), datetime('now'))",
            {"id": card_id, "name": name, "phone": phone, "user_id": user_id},
        )
    else:
        query_db_params(
            "INSERT INTO clients (id, name, phone, user_id, is_active, "
            "created_at, updated_at) "
            "VALUES (:id, :name, :phone, :user_id, 1, :created, :created)",
            {"id": card_id, "name": name, "phone": phone,
             "user_id": user_id, "created": created_at},
        )
    return card_id


def _insert_staff_card() -> str:
    """Raw SQL staff card (the ``staff.user_id`` anchor for a master)."""
    staff_id = f"staff-{uuid_mod.uuid4().hex[:12]}"
    query_db_params(
        "INSERT INTO staff (id, first_name, last_name, sort_order, "
        "is_active, created_at, updated_at) "
        "VALUES (:id, 'Тест', 'Стаффов', 0, 1, datetime('now'), datetime('now'))",
        {"id": staff_id},
    )
    return staff_id


# ─── A. staff phone opens the client persona (scenario 1) ─────────────────────


def test_staff_phone_opens_client_persona(api_client, login_as, dev_transport) -> None:
    """An ACTIVE staff account re-enters via OTP as a CLIENT persona: the
    staff session and the staff row survive untouched, a client card is
    bound, a client-audience session is issued alongside the staff one."""
    from src.auth.passwords import hash_password

    phone = "+79990110001"
    password = "staff-pass-1"
    password_hash = hash_password(password)
    user = insert_user(
        phone, password_hash, role="master", master_id=_insert_staff_card(),
    )

    # 0) the #319 settings row exists BEFORE the client flow — the reuse
    # must leave it byte-identical (spec §8: «сохраняет … настройки»).
    settings_before = query_db(
        f"SELECT * FROM user_settings WHERE user_id = '{user['id']}'"
    )
    assert len(settings_before) == 1, "guaranteed child row exists pre-login"

    # 1) password login → the staff session row (audience 'staff').
    login_as(phone, password)
    staff_sessions = query_db(
        f"SELECT audience FROM sessions WHERE user_id = '{user['id']}'"
    )
    assert len(staff_sessions) == 1
    assert staff_sessions[0]["audience"] == "staff"

    # 2) OTP request for the staff phone → a REAL code (RED today: skip).
    code = _dev_code(api_client, phone)

    # 3) verify → 200, client cookie + session row. The freshly created
    # card IS named «Гость», but #759 §2: the verify ANSWER reads the
    # stub as ``name: null`` (``self_reported_name``) — the response
    # never calls its owner a system word.
    resp = _verify(api_client, phone, code)
    assert resp.status_code == 200, resp.text
    assert resp.json()["phone"] == phone
    assert resp.json()["name"] is None, "the stub reads null (#759)"
    assert resp.headers.get(SET_COOKIE, "").startswith("memo_client_session=")
    client_sessions = query_db(
        f"SELECT audience FROM sessions WHERE user_id = '{user['id']}' "
        f"AND audience = 'client'"
    )
    assert len(client_sessions) == 1, "a client session for the same user"

    # 4) exactly ONE user row — staff fields untouched, one new card.
    users = query_db(f"SELECT * FROM users WHERE phone = '{phone}'")
    assert len(users) == 1, "no second user row for the phone"
    row = users[0]
    assert row["role"] == "master", "staff role untouched"
    assert row["password_hash"] == password_hash, "password untouched"
    assert row["is_active"] == 1
    cards = _client_rows(phone)
    assert len(cards) == 1 and cards[0]["name"] == "Гость"
    assert cards[0]["user_id"] == user["id"]
    still_staff = query_db(
        f"SELECT audience FROM sessions WHERE user_id = '{user['id']}' "
        f"AND audience = 'staff'"
    )
    assert len(still_staff) == 1, "the staff session S still exists"

    # 4b) the settings row is byte-identical: same single row, every
    # column unchanged, no second row minted by the client flow.
    settings_after = query_db(
        f"SELECT * FROM user_settings WHERE user_id = '{user['id']}'"
    )
    assert settings_after == settings_before, "settings untouched by reuse"

    # 5) the client cookie drives the client cabinet.
    assert api_client.get("/api/v1/my/client").status_code == 200


def test_staff_phone_reuses_own_client_card(api_client, dev_transport) -> None:
    """Own-card priority: a staff user who ALREADY owns a client card
    re-enters onto THAT card — no new card, the link unchanged."""
    card_name = "Своя Карточка"
    phone = "+79990110002"
    own_card = _insert_card(phone, name=card_name)
    user = insert_user(
        phone, "some-hash", role="master",
        master_id=_insert_staff_card(), client_id=own_card,
    )

    code = _dev_code(api_client, phone)  # RED today: skip → no dev_code
    resp = _verify(api_client, phone, code)
    assert resp.status_code == 200, resp.text
    assert resp.json()["name"] == card_name, "the OWN card's name"

    cards = _client_rows(phone)
    assert len(cards) == 1, "no new card row was created for the phone"
    assert cards[0]["id"] == own_card
    assert cards[0]["user_id"] == user["id"], "own card's user_id unchanged"


# ─── C. uniform 202 envelope + matching response time (scenario 4) ────────────


def test_otp_request_has_uniform_202(api_client, stub_transport) -> None:
    """Anti-enumeration (§4.2): unknown, active-staff, active-client-only
    and inactive phones get a byte-identical 202 envelope, and a known
    (active staff) phone is served within the same time band as an
    unknown one — the skip must not be measurable from outside."""
    from src.auth import service as service_module

    unknown = "+79990220001"
    staff_phone = "+79990220002"
    insert_user(
        staff_phone, "some-hash", role="master", master_id=_insert_staff_card(),
    )
    client_phone = "+79990220003"
    client_card = _insert_card(client_phone, name="Клиент Один")
    insert_user(client_phone, None, role=None, client_id=client_card)
    inactive_phone = "+79990220004"
    insert_user(inactive_phone, "some-hash", role="master")
    query_db_params(
        "UPDATE users SET is_active = 0 WHERE phone = :p", {"p": inactive_phone},
    )

    # Timing first — 7 interleaved pairs, a FRESH phone pair per iteration
    # (the 5-sends/15-min phone limit must not trip), counters cleared per
    # iteration (the 5-distinct-phones/IP limit must not trip either).
    known_times: list[float] = []
    unknown_times: list[float] = []
    for i in range(1, 8):
        kphone = f"+7999044{i:04d}"  # active staff per pair, created up front
        insert_user(
            kphone, "some-hash", role="master", master_id=_insert_staff_card(),
        )
    for i in range(1, 8):
        service_module._FAILURE_COUNTERS.clear()
        service_module._OTP_PHONES_PER_IP.clear()
        uphone = f"+7999033{i:04d}"
        kphone = f"+7999044{i:04d}"
        t0 = time.perf_counter()
        r_unknown = _request(api_client, uphone)
        unknown_times.append(time.perf_counter() - t0)
        assert r_unknown.status_code == 202, r_unknown.text
        t0 = time.perf_counter()
        r_known = _request(api_client, kphone)
        known_times.append(time.perf_counter() - t0)
        assert r_known.status_code == 202, r_known.text

    ratio = statistics.median(known_times) / statistics.median(unknown_times)
    assert 0.5 <= ratio <= 2.0, (
        f"anti-enumeration timing: median(known)/median(unknown) = {ratio:.3f}"
    )

    # Uniform envelope: one byte-identical 202 body for all four classes.
    bodies: list[bytes] = []
    for phone in (unknown, staff_phone, client_phone, inactive_phone):
        resp = _request(api_client, phone)
        assert resp.status_code == 202, resp.text
        bodies.append(resp.content)
    assert bodies[0] == b"{}", (
        f"unknown phone must not leak a code envelope: {bodies[0]!r}"
    )
    assert len(set(bodies)) == 1, f"202 bodies must be byte-identical: {bodies}"

    # The active phones were really served through the transport.
    sent_phones = {p for p, _ in stub_transport.sent}
    assert staff_phone in sent_phones, "an active staff phone receives a code"
    assert client_phone in sent_phones, "an active client phone receives a code"


# ─── D. active client-only user can re-enter (scenario 5) ─────────────────────


def test_active_client_only_user_can_reenter(api_client, dev_transport) -> None:
    """A returning client-only account (role NULL after Task 1) must get a
    code and log in again onto its OWN card — no duplicates, no new row."""
    phone = "+79990110003"
    card = _insert_card(phone, name="Возвращается")
    user = insert_user(phone, None, role=None, client_id=card)

    code = _dev_code(api_client, phone)  # RED today: skip → no dev_code
    resp = _verify(api_client, phone, code)
    assert resp.status_code == 200, resp.text
    assert resp.json()["phone"] == phone
    assert resp.json()["name"] == "Возвращается"
    assert resp.headers.get(SET_COOKIE, "").startswith("memo_client_session=")

    users = query_db(f"SELECT * FROM users WHERE phone = '{phone}'")
    assert len(users) == 1, "still exactly one user row"
    assert users[0]["role"] is None, "client-only role stays NULL"
    assert users[0]["is_active"] == 1
    cards = _client_rows(phone)
    assert len(cards) == 1, "no second card"
    assert cards[0]["id"] == card
    assert cards[0]["user_id"] == user["id"], "the same card stays linked"


# ─── E. card binding never steals a linked card (scenario 9) ──────────────────


def test_client_card_binding_never_steals_linked_card(
    api_client, dev_transport,
) -> None:
    """The card lookup filters ``user_id IS NULL``: linked cards never
    participate and another user's link is never overwritten."""
    # Case 1 — a user re-enters onto its OWN card (priority over phone
    # lookup); the sibling unlinked card on the same phone stays unlinked.
    shared = "+79990110004"
    free_c0 = _insert_card(shared, name="Старая Свободная",
                           created_at="2026-01-01 00:00:00")
    taken_c1 = _insert_card(shared, name="Занятая",
                            created_at="2026-02-01 00:00:00")
    u1_phone = "+79990110999"
    u1 = insert_user(u1_phone, None, role=None, client_id=taken_c1)

    code = _dev_code(api_client, u1_phone)  # RED today: skip → no dev_code
    resp = _verify(api_client, u1_phone, code)
    assert resp.status_code == 200, resp.text
    assert resp.json()["name"] == "Занятая", "the OWN card C1 is used"
    assert len(query_db(f"SELECT * FROM users WHERE phone = '{u1_phone}'")) == 1
    assert query_db(
        f"SELECT user_id FROM clients WHERE id = '{taken_c1}'"
    )[0]["user_id"] == u1["id"], "C1's link unchanged"
    assert query_db(
        f"SELECT user_id FROM clients WHERE id = '{free_c0}'"
    )[0]["user_id"] is None, "C0 stays unlinked"

    # Case 2 — FIRST login for a phone with no user row: two active cards,
    # one unlinked (older) + one linked to another user → the unlinked one
    # is bound, the other user's link is never stolen.
    p2 = "+79990110005"
    free2 = _insert_card(p2, name="Свободная", created_at="2026-01-01 00:00:00")
    taken2 = _insert_card(p2, name="Чужая", created_at="2026-02-01 00:00:00")
    other = insert_user("+79990110998", None, role=None, client_id=taken2)

    code2 = _dev_code(api_client, p2)
    resp2 = _verify(api_client, p2, code2)
    assert resp2.status_code == 200, resp2.text
    u2_rows = query_db(f"SELECT * FROM users WHERE phone = '{p2}'")
    assert len(u2_rows) == 1 and u2_rows[0]["role"] is None
    assert resp2.json()["name"] == "Свободная", "the unlinked card is bound"
    assert query_db(
        f"SELECT user_id FROM clients WHERE id = '{free2}'"
    )[0]["user_id"] == u2_rows[0]["id"]
    assert query_db(
        f"SELECT user_id FROM clients WHERE id = '{taken2}'"
    )[0]["user_id"] == other["id"], "the other user's link is intact"


def test_first_login_creates_card_when_all_linked(api_client, dev_transport) -> None:
    """Sibling of E case 2: when EVERY active card on the phone is already
    linked, the first login creates a NEW card — linked cards untouched."""
    q = "+79990110006"
    linked = _insert_card(q, name="Вся Занята")
    owner = insert_user("+79990110997", None, role=None, client_id=linked)

    code = _dev_code(api_client, q)
    resp = _verify(api_client, q, code)
    assert resp.status_code == 200, resp.text

    new_user = query_db(f"SELECT * FROM users WHERE phone = '{q}'")
    assert len(new_user) == 1 and new_user[0]["role"] is None
    cards = _client_rows(q)
    assert len(cards) == 2, "a NEW card was created, none reused"
    fresh = [c for c in cards if c["id"] != linked]
    assert len(fresh) == 1 and fresh[0]["user_id"] == new_user[0]["id"]
    assert query_db(
        f"SELECT user_id FROM clients WHERE id = '{linked}'"
    )[0]["user_id"] == owner["id"], "the linked card is untouched"


# ─── F. inactive account — silent skip (regression guard, GREEN today) ────────


def test_inactive_user_phone_is_silently_skipped(api_client, dev_transport) -> None:
    """An INACTIVE user (any role) is silently skipped: 202 ``{}`` under
    the dev transport (no ``dev_code``), no ``otp_codes`` row. GREEN
    today and after Task 3.2 — the guard that the narrowed predicate
    keeps this class silent."""
    phone = "+79990110007"
    insert_user(phone, "some-hash", role="master")
    query_db_params(
        "UPDATE users SET is_active = 0 WHERE phone = :p", {"p": phone},
    )

    resp = _request(api_client, phone)
    assert resp.status_code == 202, resp.text
    assert resp.json() == {}, "no dev_code for an inactive account"
    assert _otp_rows(phone) == [], "no code row for an inactive account"


# ─── G. concurrent confirmations — one card, two sessions ─────────────────────


async def test_concurrent_confirmations_bind_one_card_and_issue_two_sessions(
    tmp_path,
) -> None:
    """Unit-level race (mirrors tests/services/test_user_settings_race.py):
    two REAL sessions on their OWN engines against one FILE SQLite (WAL +
    busy_timeout) run ``finalize_client_login`` for the same new phone.
    The insert-conflict savepoint must cover the card binding too: exactly
    one User row, exactly one bound card, two client-audience sessions on
    the winner's account. RED today: ``TypeError`` in
    ``_create_client_user`` (``client_id`` left the model in Task 1)."""
    from sqlalchemy import event, select
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from src.auth.session import Session as SessionRow
    from src.db.base import Base
    from src.models.client import Client
    from src.models.user import User
    from src.models.user_settings import UserSettings  # noqa: F401 — register table
    from src.usecases.client_login import finalize_client_login

    phone = "+79990110008"

    def _file_engine(db_path):
        engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")

        @event.listens_for(engine.sync_engine, "connect")
        def _pragmas(dbapi_conn, _record) -> None:
            cursor = dbapi_conn.cursor()
            cursor.execute("PRAGMA busy_timeout=5000")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

        return engine

    db_path = tmp_path / "confirm-race.db"
    seed = _file_engine(db_path)
    async with seed.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    seed_maker = async_sessionmaker(seed, expire_on_commit=False)
    async with seed_maker() as session:
        # The seed: ONE unlinked active card on the phone, no user yet.
        session.add(Client(phone=phone, name="Гость", channel="whatsapp"))
        await session.commit()
    await seed.dispose()

    engines = [_file_engine(db_path), _file_engine(db_path)]
    makers = [async_sessionmaker(e, expire_on_commit=False) for e in engines]

    async def confirm(maker) -> tuple[str, str]:
        async with maker() as session:
            user, token = await finalize_client_login(session, phone=phone)
            await session.commit()  # the caller owns the boundary
            return user.id, token

    # No exception may leak — gather re-raises the first failure.
    first, second = await asyncio.gather(
        confirm(makers[0]), confirm(makers[1]),
    )

    async with makers[0]() as session:
        users = (
            (await session.execute(select(User).where(User.phone == phone)))
            .scalars().all()
        )
        assert len(users) == 1, "exactly one User row for the phone"
        assert users[0].role is None, "client-only creation carries role NULL"
        uid = users[0].id
        assert first[0] == uid and second[0] == uid, (
            "the loser re-reads the winner's account"
        )
        bound = (
            (await session.execute(select(Client).where(Client.user_id == uid)))
            .scalars().all()
        )
        assert len(bound) == 1, "exactly one card got bound"
        sessions_rows = (
            (await session.execute(select(SessionRow).where(SessionRow.user_id == uid)))
            .scalars().all()
        )
        assert len(sessions_rows) == 2, "one session per confirmation"
        assert {s.audience for s in sessions_rows} == {"client"}

    for engine in engines:
        await engine.dispose()


async def test_concurrent_confirmations_of_existing_staff_user_bind_one_card(
    tmp_path,
) -> None:
    """§8.10 race variant: an EXISTING staff User (role master, password
    set, live staff-audience session) with NO Client link, confirmed
    concurrently. Same REAL-engine file-DB shape as the new-user race
    above — one User and one Client-link survive, each completed attempt
    holds its own client-audience session on the SAME card, the staff
    persona (role, password, staff session, settings) is untouched, and a
    phone-mate card already owned by ANOTHER user keeps its link (no
    steal). Unit level drives ``finalize_client_login`` directly — both
    transports converge there, so this pins the OTP shape and, with it,
    the call-check shape; transport-level code absorption is §8.5's
    API-level pins."""
    from sqlalchemy import event, select
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from src.auth.session import Session as SessionRow
    from src.db.base import Base
    from src.models.client import Client
    from src.models.staff import Staff
    from src.models.user import User
    from src.models.user_settings import UserSettings
    from src.usecases.client_login import finalize_client_login

    phone = "+79990110009"

    def _file_engine(db_path):
        engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")

        @event.listens_for(engine.sync_engine, "connect")
        def _pragmas(dbapi_conn, _record) -> None:
            cursor = dbapi_conn.cursor()
            cursor.execute("PRAGMA busy_timeout=5000")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()

        return engine

    db_path = tmp_path / "staff-confirm-race.db"
    seed = _file_engine(db_path)
    async with seed.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    seed_maker = async_sessionmaker(seed, expire_on_commit=False)
    async with seed_maker() as session:
        staff_user = User(
            phone=phone,
            role="master",
            password_hash="argon2id$existing-staff-hash",
            is_active=True,
        )
        foreign_user = User(phone="+79990110010", role=None, is_active=True)
        session.add_all([staff_user, foreign_user])
        await session.flush()
        # The staff persona's identity card (staff.user_id → the account).
        session.add(Staff(first_name="Тест", last_name="Стаффов", user_id=staff_user.id))
        # The binding target: an UNLINKED active card on the staff phone;
        # plus a phone-mate already owned by the foreign user — the race
        # must never steal it.
        target_card = Client(phone=phone, name="Целевая", channel="whatsapp")
        foreign_card = Client(
            phone=phone, name="Чужая", channel="whatsapp", user_id=foreign_user.id,
        )
        session.add_all([target_card, foreign_card])
        await session.flush()
        # The guaranteed child row + the live staff-audience session.
        session.add(UserSettings(user_id=staff_user.id, theme="dark"))
        staff_session_token = "staff-session-token-1"
        session.add(SessionRow(
            token=staff_session_token,
            user_id=staff_user.id,
            audience="staff",
            created_at=datetime(2026, 11, 1, 10, 0, 0),
            last_extended_at=datetime(2026, 11, 1, 10, 0, 0),
            idle_deadline=datetime(2026, 11, 8, 10, 0, 0),
            absolute_deadline=datetime(2026, 12, 1, 10, 0, 0),
        ))
        await session.commit()
        staff_uid, target_cid = staff_user.id, target_card.id
        foreign_uid, foreign_cid = foreign_user.id, foreign_card.id
    await seed.dispose()

    engines = [_file_engine(db_path), _file_engine(db_path)]
    makers = [async_sessionmaker(e, expire_on_commit=False) for e in engines]

    async def confirm(maker) -> tuple[str, str]:
        async with maker() as session:
            user, token = await finalize_client_login(session, phone=phone)
            await session.commit()  # the caller owns the boundary
            return user.id, token

    # No exception may leak — gather re-raises the first failure.
    first, second = await asyncio.gather(
        confirm(makers[0]), confirm(makers[1]),
    )

    async with makers[0]() as session:
        # Exactly ONE user row — the SEED one, staff persona intact.
        users = (
            (await session.execute(select(User).where(User.phone == phone)))
            .scalars().all()
        )
        assert len(users) == 1, "no second user row for the staff phone"
        staff = users[0]
        assert staff.id == staff_uid, "the seeded staff account is reused"
        assert staff.role == "master", "staff role untouched"
        assert staff.password_hash == "argon2id$existing-staff-hash", (
            "password hash untouched"
        )
        assert first[0] == staff_uid and second[0] == staff_uid, (
            "both attempts land on the SAME account"
        )

        # Exactly ONE card linked to the staff user — the unlinked target.
        bound = (
            (await session.execute(select(Client).where(Client.user_id == staff_uid)))
            .scalars().all()
        )
        assert [c.id for c in bound] == [target_cid], (
            "exactly the formerly-unlinked card got bound"
        )
        # The foreign phone-mate keeps its owner.
        foreign_now = await session.get(Client, foreign_cid)
        assert foreign_now.user_id == foreign_uid, "no foreign link overwritten"

        # Sessions: the staff one untouched + exactly one client row per
        # completed attempt.
        sessions_rows = (
            (await session.execute(select(SessionRow).where(SessionRow.user_id == staff_uid)))
            .scalars().all()
        )
        audiences = sorted(s.audience for s in sessions_rows)
        assert audiences == ["client", "client", "staff"], (
            "staff session survives; one client session per confirmation"
        )
        assert staff_session_token in {s.token for s in sessions_rows}, (
            "the pre-existing staff session row is untouched"
        )

        # The settings row: same single row, no second one minted.
        settings_rows = (
            (await session.execute(select(UserSettings).where(UserSettings.user_id == staff_uid)))
            .scalars().all()
        )
        assert len(settings_rows) == 1, "reuse never mints a settings row"
        assert settings_rows[0].theme == "dark"

    for engine in engines:
        await engine.dispose()


# ─── H. a failed guess does not absorb the code (guard + RED tail) ────────────


def test_wrong_code_does_not_absorb_valid_code(api_client, dev_transport) -> None:
    """A wrong verify → unified 401, the code row survives; the RIGHT code
    then verifies → 200 (only a SUCCESSFUL attempt absorbs)."""
    phone = "+79990110009"
    code = _dev_code(api_client, phone)

    wrong = _verify(api_client, phone, "999998" if code != "999998" else "999997")
    assert wrong.status_code == 401
    assert len(_otp_rows(phone)) == 1, "a failed guess does not consume the code"

    good = _verify(api_client, phone, code)
    assert good.status_code == 200, (
        f"the valid code must still verify after a wrong guess: {good.text}"
    )


# ─── I. send limit reaches staff phones (RED today: skip never counts) ────────


def test_otp_send_limit_applies_to_staff_phone(api_client, stub_transport) -> None:
    """An ACTIVE staff phone participates in the 5-sends/15-min budget:
    the 6th request → 429 ``AUTH_LOCKED_OUT`` with ``Retry-After``.
    RED today: skipped phones never reach the counter → endless 202s."""
    phone = "+79990110010"
    insert_user(
        phone, "some-hash", role="master", master_id=_insert_staff_card(),
    )

    for _ in range(5):
        assert _request(api_client, phone).status_code == 202
    sixth = _request(api_client, phone)
    assert sixth.status_code == 429, sixth.text
    assert sixth.json()["detail"]["code"] == ErrorCode.AUTH_LOCKED_OUT.value
    assert "retry-after" in {h.lower() for h in sixth.headers}


# ─── J. re-login can never duplicate the user row ─────────────────────────────


def test_second_user_row_is_never_created(api_client, dev_transport) -> None:
    """Two full OTP login cycles for one existing client-only account →
    still ONE user row, ONE linked card, TWO client sessions."""
    phone = "+79990110011"
    card = _insert_card(phone, name="Дважды")
    user = insert_user(phone, None, role=None, client_id=card)

    first = _verify(api_client, phone, _dev_code(api_client, phone))
    assert first.status_code == 200, first.text
    second = _verify(api_client, phone, _dev_code(api_client, phone))
    assert second.status_code == 200, second.text

    users = query_db(f"SELECT * FROM users WHERE phone = '{phone}'")
    assert len(users) == 1, "no second User row"
    cards = _client_rows(phone)
    assert len(cards) == 1 and cards[0]["user_id"] == user["id"]
    sessions = query_db(
        f"SELECT audience FROM sessions WHERE user_id = '{user['id']}'"
    )
    assert len(sessions) == 2, "one session per login"
    assert {s["audience"] for s in sessions} == {"client"}
