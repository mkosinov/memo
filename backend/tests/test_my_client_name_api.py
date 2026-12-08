"""GH #759 — client self-rename: PUT /api/v1/my/client contract.

The name typed into the web booking form reaches the client card as a
STANDALONE request after phone confirmation (spec
docs/specs/2026-12-07-client-name-self-rename-759-design.md §1) — the
booking wire (``MyRecordCreate``) deliberately carries no name.

Covered:
- happy path: a stub card («Гость») renamed, response
  ``{phone, name}``; a real name overwritten unconditionally;
- normalization: edge trim + inner whitespace collapsed BEFORE the
  length check;
- side effects: the audit row carries the old and the new value, the
  commit event set contains ``clients``; a same-name request is a 200
  with NO journal row and NO ``updated_at`` bump (an unchanged value
  emits no UPDATE — verified on the installed SQLAlchemy, 07.12.2026);
- archived card renames (no archive check, like the cabinet read);
- refusals: 401 (no cookie / staff jar / staff token in the client
  cookie), 403 (Sec-Fetch-Site cross-site, foreign Origin), 422 (empty,
  whitespace-only, >200 chars, extra field), 429 (11th successful
  rename per account per 15 min — the booking counters untouched);
- the stub word typed AS a name: stored «Гость», reads back null on
  both GET and PUT (``self_reported_name``).

Spec: docs/specs/2026-12-07-client-name-self-rename-759-design.md §1–2
Domain rules: docs/domain-rules/clients.md («Имя клиента на клиентской
поверхности (#759)»), docs/domain-rules/auth.md
"""

from __future__ import annotations

import json
import secrets

import pytest

from src.errors import ErrorCode
from src.util.utc import utc_now
from tests.conftest import insert_user, query_db, query_db_params

pytestmark = pytest.mark.api

CLIENT_PHONE = "+79995556201"
MY_CLIENT_URL = "/api/v1/my/client"


# ─── helpers (conftest direct-SQL pattern, test_my_records_api) ────────────────


def _client_card(name: str | None, phone: str, is_active: int = 1) -> str:
    """Direct-SQL client-card row → id."""
    card_id = secrets.token_hex(16)
    query_db_params(
        "INSERT INTO clients (id, name, phone, is_active, created_at, updated_at) "
        "VALUES (:id, :name, :phone, :active, datetime('now'), datetime('now'))",
        {"id": card_id, "name": name, "phone": phone, "active": is_active},
    )
    return card_id


def _owner(api_client, phone: str = CLIENT_PHONE, name: str | None = "Гость") -> dict:
    """Client account + linked card + live client session on the jar."""
    card_id = _client_card(name, phone)
    user = insert_user(phone, None, role=None, client_id=card_id)
    token = secrets.token_urlsafe(32)
    query_db_params(
        "INSERT INTO sessions (token, user_id, audience, created_at, "
        "last_extended_at, idle_deadline, absolute_deadline) VALUES "
        "(:t, :u, 'client', datetime('now'), datetime('now'), "
        "datetime('now', '+6 days'), datetime('now', '+29 days'))",
        {"t": token, "u": user["id"]},
    )
    api_client.cookies.clear()
    api_client.cookies.set("memo_client_session", token)
    user["card_id"] = card_id
    return user


def _card_row(card_id: str) -> dict:
    return query_db(f"SELECT * FROM clients WHERE id = '{card_id}'")[0]


def _audit_rows(card_id: str) -> list[dict]:
    return query_db(
        f"SELECT * FROM audit_logs WHERE entity = 'clients' "
        f"AND entity_id = '{card_id}' ORDER BY rowid"
    )


# ─── fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def _clear_my_name_counters():
    """Isolate the module-level in-memory counter store between tests."""
    from src.auth import service as service_module

    service_module._FAILURE_COUNTERS.clear()
    yield
    service_module._FAILURE_COUNTERS.clear()


@pytest.fixture
def pinned_origins(monkeypatch):
    """A concrete CORS list (tests must not depend on the env file's list)."""
    from src.core.config import settings

    monkeypatch.setattr(settings, "CORS_ORIGINS", ["http://localhost:3000"])


# ─── happy path: overwrite is unconditional ────────────────────────────────────


class TestHappyPath:
    def test_stub_card_renamed_response_and_db(
        self, api_client,
    ) -> None:
        """The owner complaint scenario: the stub card takes the typed
        name; the answer is exactly ``{phone, name}``."""
        owner = _owner(api_client, name="Гость")

        resp = api_client.put(MY_CLIENT_URL, json={"name": "Максим"})
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"phone": owner["phone"], "name": "Максим"}

        assert _card_row(owner["card_id"])["name"] == "Максим"

    def test_real_name_overwritten_unconditionally(self, api_client) -> None:
        """No stub/previous-value comparison: any sent name lands."""
        owner = _owner(api_client, name="Анна Клиент")

        resp = api_client.put(MY_CLIENT_URL, json={"name": "Мария"})
        assert resp.status_code == 200, resp.text
        assert resp.json()["name"] == "Мария"
        assert _card_row(owner["card_id"])["name"] == "Мария"

    def test_normalization_trim_and_collapse(self, api_client) -> None:
        """Edge trim + inner whitespace runs collapsed BEFORE the length
        check (spec §1)."""
        owner = _owner(api_client)

        resp = api_client.put(MY_CLIENT_URL, json={"name": "  Мак сим\nКосинов  "})
        assert resp.status_code == 200, resp.text
        assert resp.json()["name"] == "Мак сим Косинов"
        assert _card_row(owner["card_id"])["name"] == "Мак сим Косинов"

    def test_archived_card_renames(self, api_client) -> None:
        """Archiving a card is not an account event: the cabinet read
        keeps working and so does the rename — no archive check."""
        owner = _owner(api_client, name="Анна Клиент")
        query_db_params(
            "UPDATE clients SET is_active = 0 WHERE id = :c",
            {"c": owner["card_id"]},
        )

        resp = api_client.put(MY_CLIENT_URL, json={"name": "Пётр"})
        assert resp.status_code == 200, resp.text
        assert resp.json()["name"] == "Пётр"
        assert _card_row(owner["card_id"])["name"] == "Пётр"

    def test_stub_word_as_name_stored_reads_null(self, api_client) -> None:
        """A client who literally types «Гость»: the DB keeps the word
        (overwrite is unconditional), but BOTH answers read it as null —
        «not named yet» (``self_reported_name``)."""
        owner = _owner(api_client, name="Анна Клиент")

        put = api_client.put(MY_CLIENT_URL, json={"name": "Гость"})
        assert put.status_code == 200, put.text
        assert put.json() == {"phone": owner["phone"], "name": None}

        get = api_client.get(MY_CLIENT_URL)
        assert get.status_code == 200
        assert get.json()["name"] is None
        assert _card_row(owner["card_id"])["name"] == "Гость"


# ─── side effects: audit row, event set, same-name no-op ───────────────────────


class TestSideEffects:
    def test_audit_row_old_and_new(self, api_client) -> None:
        """One journal row: action ``update``, ``changes`` carries the
        old and the new value (the generic patch auto-collect)."""
        owner = _owner(api_client, name="Анна Клиент")

        assert api_client.put(MY_CLIENT_URL, json={"name": "Максим"}).status_code == 200

        rows = _audit_rows(owner["card_id"])
        assert len(rows) == 1
        assert rows[0]["action"] == "update"
        assert json.loads(rows[0]["changes"]) == {"name": ["Анна Клиент", "Максим"]}

    def test_commit_event_set_contains_clients(
        self, api_client, monkeypatch,
    ) -> None:
        """The commit publishes ``clients`` — an open admin tab refetches
        the card without a page reload (the transactional accumulator)."""
        from src.services import decorators as decorators_module

        _owner(api_client)
        seen: list[set[str]] = []
        original = decorators_module.hub.publish
        monkeypatch.setattr(
            decorators_module.hub,
            "publish",
            lambda entities, origin: (
                seen.append(set(entities)),
                original(entities, origin),
            ),
        )

        resp = api_client.put(MY_CLIENT_URL, json={"name": "Максим"})
        assert resp.status_code == 200, resp.text
        assert seen == [{"clients"}], "exactly one publish, clients in the set"

    def test_same_name_no_journal_no_updated_at(self, api_client) -> None:
        """Same name → 200, NO journal row, ``updated_at`` untouched: an
        unchanged assignment emits no UPDATE (spec §1, panel finding
        rejected by experiment)."""
        owner = _owner(api_client, name="Анна Клиент")
        before = _card_row(owner["card_id"])["updated_at"]

        resp = api_client.put(MY_CLIENT_URL, json={"name": "Анна Клиент"})
        assert resp.status_code == 200, resp.text
        assert resp.json()["name"] == "Анна Клиент"

        after = _card_row(owner["card_id"])["updated_at"]
        assert after == before, "an unchanged value must not bump updated_at"
        assert _audit_rows(owner["card_id"]) == []


# ─── guards: session, Sec-Fetch-Site, Origin ───────────────────────────────────


class TestGuards:
    def test_no_cookie_401(self, api_client) -> None:
        api_client.cookies.clear()
        resp = api_client.put(MY_CLIENT_URL, json={"name": "Максим"})
        assert resp.status_code == 401
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value

    def test_staff_session_jar_not_read_401(self, api_client) -> None:
        """api_client holds a LIVE staff ``memo_staff_session`` — the
        client resolver must not see it (cookie-name separation)."""
        resp = api_client.put(MY_CLIENT_URL, json={"name": "Максим"})
        assert resp.status_code == 401
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value

    def test_staff_token_in_client_cookie_401(self, api_client) -> None:
        """A staff session token COPIED into the client cookie name fails
        the CLIENT-audience match → 401 (cross-presentation, the
        ``test_client_session_api`` pattern)."""
        staff_token = api_client.cookies.get("memo_staff_session")
        assert staff_token, "api_client fixture must arrive logged in"
        api_client.cookies.clear()
        api_client.cookies.set("memo_client_session", staff_token)

        resp = api_client.put(MY_CLIENT_URL, json={"name": "Максим"})
        assert resp.status_code == 401
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_UNAUTHORIZED.value

    def test_cross_site_sec_fetch_403(self, api_client, pinned_origins) -> None:
        """The Sec-Fetch-Site line of the booking CSRF posture."""
        _owner(api_client)
        resp = api_client.put(
            MY_CLIENT_URL,
            json={"name": "Максим"},
            headers={"Sec-Fetch-Site": "cross-site"},
        )
        assert resp.status_code == 403

    def test_foreign_origin_403(self, api_client, pinned_origins) -> None:
        """The Origin line: a foreign origin never passes."""
        _owner(api_client)
        resp = api_client.put(
            MY_CLIENT_URL,
            json={"name": "Максим"},
            headers={
                "Sec-Fetch-Site": "same-origin",
                "Origin": "https://evil.example",
            },
        )
        assert resp.status_code == 403

    def test_pinned_origin_passes(self, api_client, pinned_origins) -> None:
        """The same CORS-listed origin passes both lines."""
        _owner(api_client)
        resp = api_client.put(
            MY_CLIENT_URL,
            json={"name": "Максим"},
            headers={
                "Sec-Fetch-Site": "same-origin",
                "Origin": "http://localhost:3000",
            },
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["name"] == "Максим"


# ─── 422: the strict wire ──────────────────────────────────────────────────────


class TestValidation:
    def test_empty_name_422(self, api_client) -> None:
        _owner(api_client)
        resp = api_client.put(MY_CLIENT_URL, json={"name": ""})
        assert resp.status_code == 422

    def test_whitespace_only_422(self, api_client) -> None:
        _owner(api_client)
        resp = api_client.put(MY_CLIENT_URL, json={"name": "   \n\t  "})
        assert resp.status_code == 422

    def test_over_200_chars_422(self, api_client) -> None:
        _owner(api_client)
        resp = api_client.put(MY_CLIENT_URL, json={"name": "М" * 201})
        assert resp.status_code == 422

    def test_exactly_200_chars_ok(self, api_client) -> None:
        _owner(api_client)
        resp = api_client.put(MY_CLIENT_URL, json={"name": "М" * 200})
        assert resp.status_code == 200, resp.text
        assert len(resp.json()["name"]) == 200

    def test_extra_field_422(self, api_client) -> None:
        """``extra="forbid"``: the wire carries the name only — a stray
        ``client_id`` (or any other key) is a 422."""
        _owner(api_client)
        resp = api_client.put(
            MY_CLIENT_URL, json={"name": "Максим", "client_id": "abc"}
        )
        assert resp.status_code == 422


# ─── 429: 10 successful renames per account per 15 minutes ─────────────────────


class TestRateLimit:
    def _store(self) -> dict:
        from src.auth import service as service_module

        return service_module._FAILURE_COUNTERS

    def test_11th_rename_429(self, api_client) -> None:
        """The gate rejects at the 10-success ceiling with the same
        lockout shape as the booking anti-spam."""
        owner = _owner(api_client)
        self._store()[f"myname:{owner['id']}"] = (10, utc_now())

        resp = api_client.put(MY_CLIENT_URL, json={"name": "Максим"})
        assert resp.status_code == 429
        assert resp.json()["detail"]["code"] == ErrorCode.AUTH_LOCKED_OUT.value
        assert "retry-after" in {h.lower() for h in resp.headers}
        assert _card_row(owner["card_id"])["name"] == "Гость", "429 never writes"

    def test_successful_rename_registers_counter(self, api_client) -> None:
        owner = _owner(api_client)
        assert api_client.put(MY_CLIENT_URL, json={"name": "Максим"}).status_code == 200
        assert self._store()[f"myname:{owner['id']}"][0] == 1

    def test_failed_request_never_consumes_budget(self, api_client) -> None:
        """422 rejections don't feed the window (only successes count)."""
        owner = _owner(api_client)
        assert api_client.put(MY_CLIENT_URL, json={"name": ""}).status_code == 422
        assert f"myname:{owner['id']}" not in self._store()

    def test_booking_counters_untouched(self, api_client) -> None:
        """The rename limit shares the device, not the counters: booking
        keys never appear from name requests."""
        owner = _owner(api_client)
        for _ in range(3):
            assert api_client.put(MY_CLIENT_URL, json={"name": "Максим"}).status_code == 200
        store = self._store()
        assert store[f"myname:{owner['id']}"][0] == 3
        assert f"mybook:records:{owner['id']}" not in store
        assert f"mybook:visits:{owner['id']}" not in store

    def test_limit_isolated_per_account(self, api_client) -> None:
        """Another account's tripped rename wire never blocks this one."""
        _owner(api_client)
        self._store()["myname:someone-else"] = (10, utc_now())

        resp = api_client.put(MY_CLIENT_URL, json={"name": "Максим"})
        assert resp.status_code == 200, resp.text


# ─── domain unit: self_reported_name ───────────────────────────────────────────


class TestSelfReportedNameUnit:
    """``self_reported_name`` — the read rule's four branches (spec §2)."""

    def test_none(self) -> None:
        from src.domain.client_names import self_reported_name

        assert self_reported_name(None) is None

    def test_empty(self) -> None:
        from src.domain.client_names import self_reported_name

        assert self_reported_name("") is None

    def test_stub(self) -> None:
        from src.domain.client_names import CLIENT_STUB_NAME, self_reported_name

        assert CLIENT_STUB_NAME == "Гость"
        assert self_reported_name("Гость") is None

    def test_real_name(self) -> None:
        from src.domain.client_names import self_reported_name

        assert self_reported_name("Максим") == "Максим"
