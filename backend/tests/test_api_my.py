"""GH #262 Task 1 — the staff profile, on the #584 branch paths.

The flat ``MyProfileResponse`` contract (GH #262 §4) re-homed by #584
spec §4.3: writes/reads live under ``/api/v1/my/master`` (this module's
master-role users) and ``/api/v1/my/admin`` (the cardless/sectionless
admin tests); the response grew the account half
(``user_id``/``phone``/``email``/``permissions`` + the master-branch
section/snapshot) — pinned exhaustively in
``test_api_my_staff_branches.py``; here the profile HALF is the subject.

Covers the plan RED list (spec §3.1/§4, D3/D7, domain-rules/profile.md):

* GET flat profile exactly per §4 (role, has_staff, has_master, card
  names/avatar, specialties array — the linked direction titles,
  alphabetical, GH #599 — private fields);
* ``has_staff=false`` for a user without a card OR with an archived card
  (names null; name writes ignored in that state);
* ``has_master=false`` when the master section is absent/archived
  (specialties null);
* PUT semantics: omitted key = keep, explicit null = clear;
* first/last name required when present (no null/empty) → written to the
  staff card;
* ``specialties`` in the PUT body ignored (read-only, #266 D5);
* lazy ``user_profiles`` creation (no pre-seeding, not even on GET);
* ONE transaction: staff fields + profile fields (a failed PUT persists
  nothing);
* emits the EXISTING ``staff`` SSE entity (never a ``user_profiles`` one);
* public GET /api/v1/masters (and /api/v1/staff) key sets contain none of
  the private field keys.
"""

import uuid

import pytest

from src.auth.passwords import hash_password
from src.events.hub import hub
from tests.conftest import delete_settings_row, insert_user, query_db

pytestmark = pytest.mark.api

MY_PASSWORD = "my-pass-123"

#: #584 §4.3 branch mounts (master-role tests ↔ master branch, the
#: cardless/sectionless admin tests ↔ admin branch).
MASTER_URL = "/api/v1/my/master"
ADMIN_URL = "/api/v1/my/admin"

#: Private half of the flat profile (spec §3.1) — must never appear as a
#: key in any public serializer.
PRIVATE_KEYS = {
    "patronymic",
    "birth_date",
    "residence_address",
    "birth_place",
    "passport_series_number",
    "passport_issued_date",
    "passport_issued_by",
    "registration_address",
}

_FULL_PROFILE_SHAPE = {
    "role",
    "has_staff",
    "has_master",
    "first_name",
    "last_name",
    "avatar_url",
    "specialties",
    *PRIVATE_KEYS,
}

#: The #584 staff response = the flat profile + the account half; the
#: master-branch section key and the read-only ``positions`` (#845) ride
#: along (``MyStaffProfileResponse``). No ``master`` snapshot key (#845).
STAFF_PROFILE_SHAPE = _FULL_PROFILE_SHAPE | {
    "user_id", "phone", "email", "permissions", "master_section", "positions",
}


@pytest.fixture(scope="module")
def _my_hash() -> str:
    """Hash the test password once per module (Argon2 is slow)."""
    return hash_password(MY_PASSWORD)


@pytest.fixture
def anon(app, db_engine):
    """Unauthenticated TestClient (401/privacy probes)."""
    from fastapi.testclient import TestClient

    client = TestClient(app)
    yield client
    client.close()


@pytest.fixture
def subscriber():
    """Subscribe to the SSE hub for ONE test; drain on exit."""
    q = hub.subscribe()
    try:
        yield q
    finally:
        hub.unsubscribe(q)


def _drain(q) -> list[tuple[set[str], object]]:
    events: list[tuple[set[str], object]] = []
    while not q.empty():
        events.append(q.get_nowait())
    return events


def _make_staff_user(
    api_client,
    login_as,
    _my_hash,
    *,
    with_master: bool = True,
    archive_card: bool = False,
    archive_section: bool = False,
    role: str = "master",
):
    """Create a staff card (+ optional master section) and a linked login.

    Returns ``(client, staff_id)``. ``archive_card`` flips ONLY the person
    flag (archive_master/archive_user unchecked) so the card-archive tests
    stay independent of the section/user flags.
    """
    phone = f"+7999{uuid.uuid4().hex[:7]}"
    card: dict = {"first_name": "Мария", "last_name": "Иванова"}
    if with_master:
        card["master"] = {"specialty": "живопись, керамика", "color": "#5B8C7A"}
    resp = api_client.post("/api/v1/staff", json=card)
    assert resp.status_code == 201, resp.text
    staff_id = resp.json()["id"]

    if archive_section:
        section = {"specialty": "живопись, керамика", "color": "#5B8C7A", "archived": True}
        resp = api_client.patch(f"/api/v1/staff/{staff_id}", json={"master": section})
        assert resp.status_code == 200, resp.text
    if archive_card:
        resp = api_client.post(
            f"/api/v1/staff/{staff_id}/archive",
            json={"archive_master": False, "archive_user": False},
        )
        assert resp.status_code == 200, resp.text

    insert_user(phone, _my_hash, role=role, master_id=staff_id)
    return login_as(phone, MY_PASSWORD), staff_id


def _make_cardless_user(login_as, _my_hash, *, role: str = "admin"):
    """A user with NO staff card (pure admin / D7 «Аноним» case)."""
    phone = f"+7999{uuid.uuid4().hex[:7]}"
    insert_user(phone, _my_hash, role=role)
    return login_as(phone, MY_PASSWORD)


def _user_id(client) -> str:
    me = client.get("/api/v1/my")
    assert me.status_code == 200, me.text
    return me.json()["id"]


# ─── profile shape (GET on the #584 staff branches) ────────────────────────────
#
# The profile read is the branch GET now (#584 §4.3 re-homed the GH #262
# surface); the response grew the account half — the full staff-shape key
# set is pinned here once, the account-half values in
# ``test_api_my_staff_branches.py``.


class TestGetMyProfile:
    def test_flat_shape_with_card_and_section(
        self, api_client, login_as, _my_hash
    ) -> None:
        """Exact §4 response: card names, specialties array, private fields."""
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(MASTER_URL, json={
            "patronymic": "Петровна",
            "birth_date": "1990-05-01",
            "residence_address": "ул. Ленина, 1",
            "birth_place": "Москва",
            "passport_series_number": "4510 123456",
            "passport_issued_date": "2010-06-15",
            "passport_issued_by": "ОВД Москвы",
            "registration_address": "ул. Тверская, 5",
        })
        assert resp.status_code == 200, resp.text

        body = client.get(MASTER_URL).json()
        assert set(body.keys()) == STAFF_PROFILE_SHAPE
        assert {key: body[key] for key in _FULL_PROFILE_SHAPE} == {
            "role": "master",
            "has_staff": True,
            "has_master": True,
            "first_name": "Мария",
            "last_name": "Иванова",
            "avatar_url": None,
            "specialties": ["живопись", "керамика"],
            "patronymic": "Петровна",
            "birth_date": "1990-05-01",
            "residence_address": "ул. Ленина, 1",
            "birth_place": "Москва",
            "passport_series_number": "4510 123456",
            "passport_issued_date": "2010-06-15",
            "passport_issued_by": "ОВД Москвы",
            "registration_address": "ул. Тверская, 5",
        }

    def test_specialties_alphabetical_regardless_of_link_order(
        self, api_client, login_as, _my_hash
    ) -> None:
        """GH #599 (spec §4.6): ``specialties`` is the linked direction
        titles ALPHABETICALLY — the link/input order («Керамика» was
        linked FIRST) never leaks into the response. Ordering canon =
        the same codepoint sort as the master-section display string
        (spec §4.4/§7-2: «Керамика», «Живопись» → «Живопись, Керамика»)."""
        phone = f"+7999{uuid.uuid4().hex[:7]}"
        # Non-alphabetical link order (conftest adapter → specialty_ids).
        card = {
            "first_name": "Мария",
            "last_name": "Иванова",
            "master": {"specialty": "Керамика, Живопись", "color": "#5B8C7A"},
        }
        resp = api_client.post("/api/v1/staff", json=card)
        assert resp.status_code == 201, resp.text
        staff_id = resp.json()["id"]
        insert_user(phone, _my_hash, role="master", master_id=staff_id)
        client = login_as(phone, MY_PASSWORD)

        # #584: the profile read (with ``specialties``) is the master
        # branch now — flat ``/api/v1/my`` is whoami (no ``specialties``).
        body = client.get(MASTER_URL).json()
        assert body["specialties"] == ["Живопись", "Керамика"]

    def test_requires_session(self, anon) -> None:
        assert anon.get(MASTER_URL).status_code == 401

    def test_cardless_user(
        self, api_client, login_as, _my_hash
    ) -> None:
        """No card → has_staff/has_master false, public half all null."""
        client = _make_cardless_user(login_as, _my_hash)
        body = client.get(ADMIN_URL).json()
        assert body["role"] == "admin"
        assert body["has_staff"] is False
        assert body["has_master"] is False
        assert body["first_name"] is None
        assert body["last_name"] is None
        assert body["avatar_url"] is None
        assert body["specialties"] is None
        assert all(body[k] is None for k in PRIVATE_KEYS)

    def test_archived_card_counts_as_no_staff(
        self, api_client, login_as, _my_hash
    ) -> None:
        """Archived card → has_staff=false (the edit gate) but the identity
        still shows (#845); the master section is off."""
        client, _sid = _make_staff_user(
            api_client, login_as, _my_hash, archive_card=True
        )
        body = client.get(MASTER_URL).json()
        assert body["has_staff"] is False
        assert body["has_master"] is False
        assert body["first_name"] == "Мария"
        assert body["last_name"] == "Иванова"
        assert body["avatar_url"] is None
        assert body["specialties"] is None
        assert body["master_section"] is None

    def test_no_master_section(
        self, api_client, login_as, _my_hash
    ) -> None:
        """Card without the extension → has_master=false, specialties null."""
        client, _sid = _make_staff_user(
            api_client, login_as, _my_hash, with_master=False, role="admin"
        )
        body = client.get(ADMIN_URL).json()
        assert body["has_staff"] is True
        assert body["has_master"] is False
        assert body["first_name"] == "Мария"
        assert body["specialties"] is None

    def test_archived_master_section(
        self, api_client, login_as, _my_hash
    ) -> None:
        """Archived section → has_master=false, names still present."""
        client, _sid = _make_staff_user(
            api_client, login_as, _my_hash, archive_section=True
        )
        body = client.get(MASTER_URL).json()
        assert body["has_staff"] is True
        assert body["has_master"] is False
        assert body["specialties"] is None
        assert body["first_name"] == "Мария"

    def test_get_does_not_create_profile_row(
        self, api_client, login_as, _my_hash
    ) -> None:
        """Lazy creation: GET (and only a private-field PUT) never seeds rows."""
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        client.get(MASTER_URL)
        rows = query_db("SELECT COUNT(*) AS n FROM user_profiles")
        assert rows[0]["n"] == 0

    def test_user_deleted_after_login_gets_401_not_500(
        self, api_client, login_as, _my_hash
    ) -> None:
        """A session outliving its user row (deleted server-side) gets the
        auth-guard 401 envelope on /my — never an assert crash or 500."""
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        user_id = _user_id(client)
        query_db(f"DELETE FROM users WHERE id = '{user_id}'")

        resp = client.get(MASTER_URL)
        assert resp.status_code == 401
        assert resp.json()["detail"]["code"] == "AUTH_UNAUTHORIZED"


# ─── PUT on the staff branches (#584 §4.3) ────────────────────────────────────


class TestPutMyProfile:
    def test_requires_session(self, anon) -> None:
        resp = anon.put(MASTER_URL, json={"patronymic": "X"})
        assert resp.status_code == 401

    def test_cross_site_fetch_rejected(
        self, api_client, login_as, _my_hash
    ) -> None:
        """PUT carries verify_fetch_metadata: Sec-Fetch-Site: cross-site → 403."""
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(
            MASTER_URL,
            json={"patronymic": "X"},
            headers={"sec-fetch-site": "cross-site"},
        )
        assert resp.status_code == 403

    def test_omitted_key_keeps_value(
        self, api_client, login_as, _my_hash
    ) -> None:
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        client.put(MASTER_URL, json={"patronymic": "Петровна"})
        resp = client.put(MASTER_URL, json={"birth_place": "Москва"})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["patronymic"] == "Петровна"  # omitted → kept
        assert body["birth_place"] == "Москва"

    def test_explicit_null_clears(
        self, api_client, login_as, _my_hash
    ) -> None:
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        client.put(MASTER_URL, json={
            "patronymic": "Петровна",
            "residence_address": "ул. Ленина, 1",
        })
        resp = client.put(MASTER_URL, json={"patronymic": None})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["patronymic"] is None  # explicit null → cleared
        assert body["residence_address"] == "ул. Ленина, 1"  # omitted → kept

    def test_names_required_when_present_null(
        self, api_client, login_as, _my_hash
    ) -> None:
        """Explicit null on a NOT-NULL card column → 422 (null clears only
        nullable columns)."""
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(MASTER_URL, json={"first_name": None})
        assert resp.status_code == 422
        assert client.get(MASTER_URL).json()["first_name"] == "Мария"

    def test_names_required_when_present_empty(
        self, api_client, login_as, _my_hash
    ) -> None:
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(MASTER_URL, json={"last_name": ""})
        assert resp.status_code == 422

    def test_names_written_to_staff_card(
        self, api_client, login_as, _my_hash
    ) -> None:
        client, staff_id = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(
            MASTER_URL, json={"first_name": "Жанна", "last_name": "Петрова"}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["first_name"] == "Жанна"
        # The admin staff view sees the same card change.
        card = api_client.get(f"/api/v1/staff/{staff_id}").json()
        assert card["first_name"] == "Жанна"
        assert card["last_name"] == "Петрова"

    def test_name_writes_ignored_without_card(
        self, login_as, _my_hash
    ) -> None:
        """D7: no card → name writes ignored, private fields fully usable."""
        client = _make_cardless_user(login_as, _my_hash)
        resp = client.put(
            ADMIN_URL,
            json={"first_name": "Жанна", "last_name": "Петрова", "patronymic": "Сергеевна"},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["has_staff"] is False
        assert body["first_name"] is None
        assert body["last_name"] is None
        assert body["patronymic"] == "Сергеевна"

    def test_name_writes_ignored_when_card_archived(
        self, api_client, login_as, _my_hash
    ) -> None:
        client, _sid = _make_staff_user(
            api_client, login_as, _my_hash, archive_card=True
        )
        resp = client.put(MASTER_URL, json={"first_name": "Жанна"})
        assert resp.status_code == 200, resp.text
        # #845: the write is ignored; the archived card's name still shows.
        assert resp.json()["first_name"] == "Мария"

    def test_specialties_ignored_on_write(
        self, api_client, login_as, _my_hash
    ) -> None:
        """Read-only: the admin owns specialty (#266 D5)."""
        client, staff_id = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(
            MASTER_URL, json={"specialties": ["керамика", "скетчинг"]}
        )
        assert resp.status_code == 200, resp.text
        # GH #599: the directions are the staff_specialties links (the
        # masters CSV column is gone); PUT /my specialties stays IGNORED.
        links = query_db(
            "SELECT s.title FROM staff_specialties ss"
            " JOIN specialties s ON s.id = ss.specialty_id"
            f" WHERE ss.staff_id = '{staff_id}' ORDER BY s.title"
        )
        assert [r["title"] for r in links] == ["живопись", "керамика"]
        assert client.get(MASTER_URL).json()["specialties"] == [
            "живопись", "керамика",
        ]

    def test_lazy_profile_row_created_on_private_put(
        self, api_client, login_as, _my_hash
    ) -> None:
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(MASTER_URL, json={"patronymic": "Сергеевна"})
        assert resp.status_code == 200, resp.text
        user_id = _user_id(client)
        rows = query_db(
            f"SELECT patronymic FROM user_profiles WHERE user_id = '{user_id}'"
        )
        assert len(rows) == 1
        assert rows[0]["patronymic"] == "Сергеевна"

    def test_empty_body_changes_nothing(
        self, api_client, login_as, _my_hash
    ) -> None:
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(MASTER_URL, json={})
        assert resp.status_code == 200, resp.text
        rows = query_db("SELECT COUNT(*) AS n FROM user_profiles")
        assert rows[0]["n"] == 0

    def test_passport_series_number_normalized(
        self, api_client, login_as, _my_hash
    ) -> None:
        """Trim + collapse inner whitespace runs on save (spec §3.1)."""
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(
            MASTER_URL, json={"passport_series_number": "  4510   123456 "}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["passport_series_number"] == "4510 123456"

    def test_avatar_url_write_and_clear(
        self, api_client, login_as, _my_hash
    ) -> None:
        """avatar_url rides the staff card: value writes, null clears."""
        client, staff_id = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(
            MASTER_URL, json={"avatar_url": "/api/v1/files/avatar/x.jpg"}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["avatar_url"] == "/api/v1/files/avatar/x.jpg"
        card = api_client.get(f"/api/v1/staff/{staff_id}").json()
        assert card["avatar_url"] == "/api/v1/files/avatar/x.jpg"

        resp = client.put(MASTER_URL, json={"avatar_url": None})
        assert resp.status_code == 200, resp.text
        assert resp.json()["avatar_url"] is None

    def test_single_transaction_all_or_nothing(
        self, api_client, login_as, _my_hash
    ) -> None:
        """A failed PUT persists NOTHING: no staff change, no profile row."""
        client, staff_id = _make_staff_user(api_client, login_as, _my_hash)
        resp = client.put(MASTER_URL, json={
            "first_name": "Жанна",          # valid card write
            "patronymic": "Петровна",       # valid private write
            "last_name": None,              # invalid → whole tx rolls back
        })
        assert resp.status_code == 422
        rows = query_db(
            f"SELECT first_name FROM staff WHERE id = '{staff_id}'"
        )
        assert rows[0]["first_name"] == "Мария"
        rows = query_db("SELECT COUNT(*) AS n FROM user_profiles")
        assert rows[0]["n"] == 0
        assert client.get(MASTER_URL).json()["patronymic"] is None


    def test_single_transaction_injected_failure_rolls_back_everything(
        self, api_client, login_as, _my_hash, monkeypatch
    ) -> None:
        """Atomicity proven at the seam: a crash AFTER the staff write +
        lazy-profile flush (but before commit) rolls back BOTH halves —
        one @transactional unit (spec §4)."""
        from fastapi import HTTPException

        from src.services import profile as profile_module

        client, staff_id = _make_staff_user(api_client, login_as, _my_hash)

        def _boom(*args, **kwargs):
            # Handled exception → 500 response in-band (a bare RuntimeError
            # would be re-raised by TestClient past the ServerError
            # middleware); the rollback path is identical.
            raise HTTPException(status_code=500, detail="boom after writes")

        monkeypatch.setattr(profile_module.ProfileService, "_to_response", _boom)

        resp = client.put(MASTER_URL, json={
            "first_name": "Жанна", "patronymic": "Петровна",
        })
        assert resp.status_code == 500
        rows = query_db(
            f"SELECT first_name FROM staff WHERE id = '{staff_id}'"
        )
        assert rows[0]["first_name"] == "Мария"
        rows = query_db("SELECT COUNT(*) AS n FROM user_profiles")
        assert rows[0]["n"] == 0


# ─── SSE emit (existing `staff` entity only) ──────────────────────────────────


class TestSseEmit:
    def test_put_emits_existing_staff_entity(
        self, api_client, login_as, _my_hash, subscriber
    ) -> None:
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        _drain(subscriber)  # discard setup events (card/section writes)
        resp = client.put(MASTER_URL, json={"first_name": "Жанна"})
        assert resp.status_code == 200, resp.text

        events = _drain(subscriber)
        entities = {entity for es, _origin in events for entity in es}
        assert "staff" in entities
        assert "user_profiles" not in entities

    def test_private_only_put_still_emits_staff(
        self, api_client, login_as, _my_hash, subscriber
    ) -> None:
        """One @transactional method → one `staff` event even when only the
        private half changed (spec §4: the method emits the staff event)."""
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        _drain(subscriber)  # discard setup events (card/section writes)
        resp = client.put(MASTER_URL, json={"patronymic": "Петровна"})
        assert resp.status_code == 200, resp.text

        events = _drain(subscriber)
        assert events, "expected at least one published event"
        for entities, _origin in events:
            assert "user_profiles" not in entities
        assert any("staff" in entities for entities, _ in events)

    def test_get_emits_nothing(
        self, api_client, login_as, _my_hash, subscriber
    ) -> None:
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        _drain(subscriber)  # discard setup events (card/section writes)
        client.get(MASTER_URL)
        assert _drain(subscriber) == []


# ─── Public/private boundary (D3 — structural) ────────────────────────────────


def _collect_keys(node: object, acc: set) -> None:
    if isinstance(node, dict):
        for key, value in node.items():
            acc.add(key)
            _collect_keys(value, acc)
    elif isinstance(node, list):
        for item in node:
            _collect_keys(item, acc)


class TestPublicBoundary:
    def test_public_masters_leak_no_private_keys(
        self, api_client, login_as, _my_hash, anon
    ) -> None:
        """Anonymous masters dictionary: no private field key anywhere (S4).

        GH #606: the anonymous surface is ``GET /api/v1/public/masters``
        now (bare ``GET /masters`` is staff-only, masters:read) — the
        boundary probe rides the showcase route.
        """
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        client.put(MASTER_URL, json={
            "patronymic": "Петровна",
            "passport_series_number": "4510 123456",
            "registration_address": "ул. Тверская, 5",
        })
        resp = anon.get("/api/v1/public/masters")
        assert resp.status_code == 200, resp.text
        keys: set = set()
        _collect_keys(resp.json(), keys)
        assert not (keys & PRIVATE_KEYS), keys & PRIVATE_KEYS

    def test_staff_view_leaks_no_private_keys(
        self, api_client, login_as, _my_hash
    ) -> None:
        """Guarded GET /staff (admin) carries the card, never the profile."""
        client, _sid = _make_staff_user(api_client, login_as, _my_hash)
        client.put(MASTER_URL, json={"patronymic": "Петровна"})
        resp = api_client.get("/api/v1/staff")
        assert resp.status_code == 200, resp.text
        keys: set = set()
        _collect_keys(resp.json(), keys)
        assert not (keys & PRIVATE_KEYS), keys & PRIVATE_KEYS


# ─── GH #324 Task 5: user-settings leaf SHORT set + own-only 403 ──────────────


class TestUserSettingsDeleteFamilyShortSet:
    """DELETE /api/v1/my/admin/settings/{id} — the leaf SHORT-form contract
    (GH #324 §10: bare 422, dry_run 204, commit ``{expected: {}}``, 404
    of both kinds) + the settings entity extra: own-only 403 on a
    foreign row (the probe-read + ownership gate — spec §4.2).

    The smoke level lives in ``test_api_delete_family_routes.py``, the
    four FORM 422s in ``test_errors.py``; what this class adds on top:

    * the bare-DELETE 422 pins the row SURVIVES;
    * the own-only 403 pinned on a REAL foreign row in both branches
      (smoke used the same shape — here the foreign user is the FULL
      ``_make_staff_user`` pair, and the OWN row is asserted alive in
      both branches — the same world as the §9 e2e audience);
    * an anonymous probe: no session → 401 before any form work (the
      router-level ``require_session`` guard — the delete-family
      contract never widens access).
    """

    @staticmethod
    def _own_row(api_client) -> dict:
        """The api_client (admin) session user's settings row.

        GH #319/#377 guarantee: every live user already HAS a row — POST
        would hit the unique constraint. Drop the guaranteed row first
        (the ``test_api_user_settings.py`` §5.5 anomaly pattern), then
        POST is a clean 201 again.
        """
        me = api_client.get("/api/v1/my").json()["id"]
        delete_settings_row(me)
        resp = api_client.post("/api/v1/my/admin/settings", json={"user_id": me})
        assert resp.status_code == 201, resp.text
        return resp.json()

    def test_bare_delete_returns_422_row_alive(self, api_client) -> None:
        """§4.1: no flag, no body → 422 expected_state_required; the row
        survives."""
        settings = self._own_row(api_client)

        resp = api_client.delete(f"/api/v1/my/admin/settings/{settings['id']}")

        assert resp.status_code == 422, resp.text
        assert resp.json()["detail"] == "expected_state_required"
        assert api_client.get("/api/v1/my/admin/settings").status_code == 200

    def test_dry_run_returns_204_row_alive(self, api_client) -> None:
        """§4.4: a leaf previews empty → 204 WITHOUT deleting."""
        settings = self._own_row(api_client)

        resp = api_client.request(
            "DELETE", f"/api/v1/my/admin/settings/{settings['id']}",
            params={"dry_run": "true"},
        )

        assert resp.status_code == 204, resp.text
        assert api_client.get("/api/v1/my/admin/settings").status_code == 200

    def test_commit_unknown_id_with_body_returns_404(self, api_client) -> None:
        """§4.2: cannot-exist id WITH body → 404 (probe after the form)."""
        resp = api_client.request(
            "DELETE", "/api/v1/my/admin/settings/00000000-0000-0000-0000-000000000000",
            json={"expected": {}},
        )
        assert resp.status_code == 404, resp.text

    def test_commit_expected_empty_204_row_gone(self, api_client) -> None:
        """§4.5: the leaf commit ``{expected: {}}`` → 204, row gone.

        GH #319/#377: GET is get-or-create — «gone» means the committed
        id is replaced by a fresh defaults row (a NEW id), never a 404
        (the ``test_get_recreates_defaults_after_delete`` semantics).
        """
        settings = self._own_row(api_client)

        resp = api_client.request(
            "DELETE", f"/api/v1/my/admin/settings/{settings['id']}",
            json={"expected": {}},
        )

        assert resp.status_code == 204, resp.text
        recreated = api_client.get("/api/v1/my/admin/settings")
        assert recreated.status_code == 200
        assert recreated.json()["id"] != settings["id"]

    def test_own_only_foreign_row_403_both_branches_row_alive(
        self, api_client, login_as, _my_hash,
    ) -> None:
        """§4.2: the settings entity extra — a REAL second user hitting
        the admin's row gets 403 AUTH_FORBIDDEN in BOTH branches (the
        probe-read + ownership gate runs first); the row survives.

        #584 §4.4: the foreign user (_make_staff_user → a master) rides
        HIS master branch — admitted there, then stopped by the
        ownership gate (not by the branch guard)."""
        settings = self._own_row(api_client)  # admin's own row
        other, _sid = _make_staff_user(api_client, login_as, _my_hash)
        url = f"/api/v1/my/master/settings/{settings['id']}"

        for resp in (
            other.request("DELETE", url, params={"dry_run": "true"}),
            other.request("DELETE", url, json={"expected": {}}),
        ):
            assert resp.status_code == 403, resp.text
            assert resp.json()["detail"]["code"] == "AUTH_FORBIDDEN"
        # The owner's row survives the foreign attempts.
        assert api_client.get("/api/v1/my/admin/settings").status_code == 200

    def test_no_session_401_before_form(self, anon) -> None:
        """The router-level branch guard fires before any delete-family
        work: an anonymous bare DELETE gets 401 (never a form 422 — the
        contract never widens access)."""
        resp = anon.delete("/api/v1/my/admin/settings/00000000-0000-0000-0000-000000000000")
        assert resp.status_code == 401, resp.text
