"""
conftest.py — Memo project conftest with fixture factories.

Provides:
  - Temporary SQLite database (auto-managed, CI-safe)
  - reset_db fixture (truncate-per-test, ~10x faster than drop+create)
  - api_client fixture (function-scoped, authenticated as the fixture
    admin via /api/v1/auth/login — GH #247 T6, spec §7)
  - login_as(phone, password) factory for role-specific tests
  - Fixture factories: create_master, create_service, create_location,
    create_client, create_activity, create_record
  - query_db helper for direct SQL verification
  - Test markers: unit, api, integration, misc, pure_unit

Key patterns:
  - Uses sync TestClient, NOT AsyncClient
  - Uses truncate-per-test (DELETE FROM + PRAGMA foreign_keys=OFF), NOT rollback
  - Uses fixture-based factories, NOT factory_boy
  - Uses tempfile for DB, NOT fixed path (parallel-safe)
  - Run specific groups: pytest -m unit / pytest -m api / pytest -m integration
  - Run fast smoke: pytest -m pure_unit
"""

import asyncio
import os
import sqlite3
import tempfile
from datetime import datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

# ─── Pytest Markers ──────────────────────────────────────────────────────────────

def pytest_configure(config):
    """Register custom markers for test grouping."""
    config.addinivalue_line("markers", "unit: Fast tests, no DB (schemas, utils, validation)")
    config.addinivalue_line("markers", "api: API endpoint tests (CRUD, status codes)")
    config.addinivalue_line("markers", "integration: Complex flows, multi-step scenarios")
    config.addinivalue_line("markers", "misc: Infrastructure, health, CORS, admin")

# ─── Test Database ──────────────────────────────────────────────────────────────

# Use a temporary file for SQLite so connections work across event loops.
# In-memory SQLite (`:memory:`) creates a new database per connection, and
# ``asyncio.run()`` in ``reset_db`` runs in a different event loop than the
# TestClient's lifespan, causing "no such table" errors.
_db_file = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
_db_file.close()
_TEST_DB_URL = f"sqlite+aiosqlite:///{_db_file.name}"

os.environ["DATABASE_URL"] = _TEST_DB_URL
os.environ["ENV_FILE"] = ".env.test"

# GH #262 Task 2 — avatar files: a per-session temp FILES_DIR, set BEFORE
# any src import (the session-scoped app fixture mounts StaticFiles from
# settings once; FilesService itself re-reads settings.FILES_DIR at call
# time, so unit tests may still monkeypatch it per test).
_FILES_DIR = tempfile.mkdtemp(prefix="memo-files-")
os.environ["FILES_DIR"] = _FILES_DIR

# Path to backend root (where alembic.ini lives)
BACKEND_DIR = Path(__file__).resolve().parents[1]


# ─── Session-Scoped Fixtures ────────────────────────────────────────────────────

@pytest.fixture(scope="session")
def app():
    """Session-scoped FastAPI app. Created once per test session."""
    from src.main import create_app
    return create_app()


@pytest.fixture(scope="session")
def db_engine(app):
    """Session-scoped async engine. Schema created once via alembic upgrade.

    Yields ``db_manager.engine`` so API routes and tests share the same
    database.  FK enforcement is enabled via a pool checkout-event listener.
    """
    from alembic.config import Config
    from sqlalchemy import event

    from alembic import command
    from src.db import db_manager

    # Enable FK enforcement on every connection checkout via pool event listener.
    # SQLite has FK enforcement OFF by default — this fixes that for tests.
    # Using "checkout" (not "connect") because connection pooling reuses
    # connections, and "connect" only fires once per new DBAPI connection.
    @event.listens_for(db_manager.engine.sync_engine.pool, "checkout")
    def _set_fk_pragma_on_checkout(dbapi_conn, connection_record, connection_proxy):
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA foreign_keys = ON")
        cursor.close()

    # Run alembic once at session start to create/update schema
    db_url = str(db_manager.engine.url)
    sync_url = db_url.replace("+aiosqlite", "")
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", sync_url)
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    command.upgrade(cfg, "head")

    yield db_manager.engine


@pytest.fixture(scope="session")
def _admin_hash():
    """Hash the fixture admin password once per session (Argon2 is slow).

    Same creds T10 seeds (docs/specs/2026-09-08-auth-design.md §7):
    phone +79990000001 / password admin12345.
    """
    from src.auth.passwords import hash_password

    return hash_password(ADMIN_PASSWORD)


# Same creds T10 seeds (spec §7): every api_client test runs as this admin.
ADMIN_PHONE = "+79990000001"
ADMIN_PASSWORD = "admin12345"


class _LegacySpecialtySectionAdapter:
    """GH #599 Task 4 test adapter over the authenticated TestClient.

    Legacy staff master-section payloads carrying ``specialty`` (a title
    or CSV of titles) are translated to ``specialty_ids`` — find-or-create
    against ``/api/v1/specialties`` (the ``SeedLoader._specialty_id``
    precedent from the services side). Payloads already on the new
    contract (``specialty_ids``) pass through UNTOUCHED — the dedicated
    new-contract tests exercise the raw API. Per-test instance: the
    title→id cache dies with the client (reset_db truncates between
    tests — a cross-test cache would hold stale ids).
    """

    def __init__(self, client: TestClient) -> None:
        self._client = client
        self._by_title: dict[str, str] = {}

    def _id_for(self, title: str) -> str:
        key = title.strip().lower()
        if key not in self._by_title:
            listed = self._client.get("/api/v1/specialties/all")
            assert listed.status_code == 200, listed.text
            for row in listed.json():
                self._by_title.setdefault(row["title"].lower(), row["id"])
        if key not in self._by_title:
            created = self._client.post(
                "/api/v1/specialties", json={"title": title.strip()}
            )
            assert created.status_code == 201, created.text
            self._by_title[key] = created.json()["id"]
        return self._by_title[key]

    def _translate(self, url: str, json_body: object) -> object:
        if not (
            isinstance(json_body, dict)
            and url.startswith("/api/v1/staff")
            and isinstance(json_body.get("master"), dict)
        ):
            return json_body
        section = json_body["master"]
        if "specialty" in section and "specialty_ids" not in section:
            # Copy-on-translate: the caller's dicts are often SHARED
            # module-level constants (``MASTER_SECTION``) — in-place
            # mutation would leak stale ids into later tests.
            section = dict(section)
            titles = str(section.pop("specialty")).split(",")
            section["specialty_ids"] = [
                self._id_for(t) for t in (title.strip() for title in titles) if t
            ]
            json_body = {**json_body, "master": section}
        return json_body

    def post(self, url: str, **kwargs: object):
        if "json" in kwargs:
            kwargs["json"] = self._translate(url, kwargs["json"])
        return self._client.post(url, **kwargs)  # type: ignore[arg-type]

    def put(self, url: str, **kwargs: object):
        if "json" in kwargs:
            kwargs["json"] = self._translate(url, kwargs["json"])
        return self._client.put(url, **kwargs)  # type: ignore[arg-type]

    def patch(self, url: str, **kwargs: object):
        if "json" in kwargs:
            kwargs["json"] = self._translate(url, kwargs["json"])
        return self._client.patch(url, **kwargs)  # type: ignore[arg-type]

    def __getattr__(self, name: str):
        return getattr(self._client, name)


@pytest.fixture
def api_client(app, db_engine, _admin_hash):
    """Function-scoped TestClient, pre-authenticated as the fixture admin.

    GH #247 T6 (spec §7): the autouse ``reset_db`` truncate wipes the
    ``sessions`` table per test, so a session-scoped login would die at
    the first truncate. Instead: truncate runs first (autouse, same
    scope), then this fixture direct-INSERTs the admin user and logs in
    via ``POST /api/v1/auth/login`` — the yielded client's cookie jar
    holds the admin ``memo_staff_session`` for the whole test.

    GH #599: the yielded client WRAPS the raw TestClient in the legacy
    specialty-section adapter — old ``master={"specialty": ...}``
    payloads keep working across the suite; every non-staff call and
    every new-contract payload is untouched.

    Routers are still open, so existing tests notice only the extra users
    row. The ~20–40 ms per-test login cost is reviewer-verified
    acceptable (Argon2 hash is amortized via the session-scoped
    ``_admin_hash``; only the verify runs per test).

    Loop-safety: some suites (``asyncio_mode = "auto"``) resolve this
    fixture lazily from inside a running event loop
    (``request.getfixturevalue``) — the admin goes through the
    ``insert_user`` User factory (GH #319 §5.5: it also creates the
    UserSettings defaults row; the settings insert is loop-safe, see
    ``_ensure_settings_row``), and the client skips the context-manager
    portal (the testing lifespan is a no-op on startup; ``hub.drain`` on
    shutdown was session-end-only at baseline too).
    """
    insert_user(ADMIN_PHONE, _admin_hash, role="admin")
    c = TestClient(app)
    resp = c.post(
        "/api/v1/auth/login",
        json={"phone": ADMIN_PHONE, "password": ADMIN_PASSWORD},
    )
    assert resp.status_code == 200, f"api_client admin login failed: {resp.text}"
    yield _LegacySpecialtySectionAdapter(c)


# ─── Database Reset ─────────────────────────────────────────────────────────────

async def _truncate_all_tables(engine):
    """Delete all rows from all tables in dependency order, preserving schema.

    Uses ``PRAGMA foreign_keys=OFF`` to avoid FK violation errors during
    deletion.  ~10x faster than drop+create: ~10-20ms vs 180-330ms per test.
    """
    from src.auth.otp import OtpCode  # noqa: F401 — registers otp_codes with Base.metadata (#499)
    from src.auth.session import Session  # noqa: F401 — registers sessions with Base.metadata
    from src.db.base import Base
    from src.models import (  # noqa: F401 — register models with Base.metadata
        Activity,
        Client,
        Location,
        Master,
        Material,
        Payment,
        Photo,
        Record,
        Service,
        ServiceMaterial,
        Tag,
        Tariff,
        User,
        UserProfile,
        UserSettings,
        Visit,
        Visitor,
    )

    # GH #913: the migration's ``account_operations_no_delete`` BEFORE
    # DELETE trigger aborts any ledger DELETE — the per-table truncate
    # below would fail on the FIRST test after one that seeds ledger
    # rows. Drop both immutability triggers for the truncate and
    # recreate them (migration-identical DDL) right after: every test
    # starts from a clean ledger AND keeps live triggers (the raw-
    # UPDATE/DELETE immutability contract stays testable).
    drop_account_triggers = (
        "DROP TRIGGER IF EXISTS account_operations_no_update",
        "DROP TRIGGER IF EXISTS account_operations_no_delete",
    )
    recreate_account_triggers = (
        """
        CREATE TRIGGER account_operations_no_update
        BEFORE UPDATE ON account_operations
        BEGIN
            SELECT RAISE(ABORT, 'account_operations immutable');
        END
        """,
        """
        CREATE TRIGGER account_operations_no_delete
        BEFORE DELETE ON account_operations
        BEGIN
            SELECT RAISE(ABORT, 'account_operations immutable');
        END
        """,
    )

    async with engine.begin() as conn:
        await conn.execute(text("PRAGMA foreign_keys=OFF"))
        for stmt in drop_account_triggers:
            await conn.execute(text(stmt))
        certificate_delete_guard = (await conn.execute(text(
            "SELECT sql FROM sqlite_master WHERE name = 'certificate_operations_no_delete'",
        ))).scalar_one()
        await conn.execute(text("DROP TRIGGER certificate_operations_no_delete"))
        for table in reversed(Base.metadata.sorted_tables):
            await conn.execute(text(f"DELETE FROM {table.name}"))
        await conn.execute(text(certificate_delete_guard))
        for stmt in recreate_account_triggers:
            await conn.execute(text(stmt))
        await conn.execute(text("PRAGMA foreign_keys=ON"))


@pytest.fixture(autouse=True)
def reset_db(request, db_engine):
    """Truncate all tables before each test. Skipped for pure_unit tests.

    ~10x faster than drop+create: ~10-20ms vs 180-330ms per test.
    Schema is preserved (created once by session-scoped db_engine fixture).
    """
    if "pure_unit" in request.keywords:
        yield
        return
    asyncio.run(_truncate_all_tables(db_engine))
    yield


# ─── HTTP Client ────────────────────────────────────────────────────────────────
# api_client (authenticated, function-scoped) lives above, next to _admin_hash.


@pytest.fixture
def login_as(app):
    """Factory: fresh TestClient logged in as ``(phone, password)``.

    For role-specific tests: create the user row yourself (direct INSERT
    with ``hash_password`` — the ``_user`` pattern), then::

        other = login_as(phone, password)
        other.get("/api/v1/my")

    No ``with`` block: the client must outlive the factory call, and the
    app lifespan is a no-op in testing (hub.drain only), so a plain
    TestClient serves requests fine.
    """
    def factory(phone: str, password: str) -> TestClient:
        client = TestClient(app)
        resp = client.post(
            "/api/v1/auth/login", json={"phone": phone, "password": password}
        )
        assert resp.status_code == 200, (
            f"login_as({phone}) failed: {resp.status_code}: {resp.text}"
        )
        return client
    return factory


# ─── Frozen business clock (GH #765) ────────────────────────────────────────────

#: The shared frozen «now» of the GH #765 test contour — a naive business
#: wall-clock datetime (the ``business_now()`` canon: same frame as the
#: stored ``activity.start``). Module-level constant so every consumer
#: test module (the public-list suite here, the my-booking suite in the
#: follow-up task) pins the SAME instant.
FROZEN_BUSINESS_NOW = datetime(2030, 6, 15, 12, 0)


@pytest.fixture
def freeze_business_now(monkeypatch):
    """Factory: freeze ``business_now()`` in a TARGET module (GH #765).

    ``business_now`` is imported INTO every consumer module
    (``from src.util.business_time import business_now``), so patching
    the util module alone reaches nobody — the attribute must be
    replaced on the consumer's own namespace. Pass that module (or its
    import path); the factory is callable SEVERAL times within one
    test — each call re-pins the clock (US-5/US-6 shift the hours
    mid-test). Restored by monkeypatch at teardown.

    Usage::

        from tests.conftest import FROZEN_BUSINESS_NOW

        freeze_business_now("src.services.activity", FROZEN_BUSINESS_NOW)
        # another consumer module (follow-up task):
        freeze_business_now("src.usecases.my_booking", FROZEN_BUSINESS_NOW)
    """
    import importlib
    from types import ModuleType

    def factory(target: str | ModuleType, frozen: datetime = FROZEN_BUSINESS_NOW) -> datetime:
        module = importlib.import_module(target) if isinstance(target, str) else target
        monkeypatch.setattr(module, "business_now", lambda: frozen)
        return frozen

    return factory


# ─── Fixture Factories ──────────────────────────────────────────────────────────

@pytest.fixture
def create_master(api_client):
    """Factory: creates an ACTING MASTER via the staff card API (GH #266).

    Composes the person card + master section in ONE POST /api/v1/staff
    call and returns a ``/masters``-view-shaped dict (``id`` = staff_id,
    ``color``/``specialty`` lifted from the master section) — consumers
    (activity/record factories, guards) keep reading ``id``/``color``.

    Usage::

        master = create_master()
        master = create_master(first_name="Ольга", color="#FF0000")
    """
    _counter = 0

    def factory(**overrides):
        nonlocal _counter
        _counter += 1
        section = {
            "specialty": overrides.pop("specialty", "живопись"),
            "color": overrides.pop("color", "#5B8C7A"),
        }
        card = {
            "first_name": f"Test_{_counter}",
            "last_name": "Master",
            **overrides,
        }
        resp = api_client.post(
            "/api/v1/staff", json={**card, "master": section}
        )
        assert resp.status_code == 201, f"create_master failed: {resp.status_code}: {resp.text}"
        body = resp.json()
        return {
            "id": body["id"],
            "first_name": body["first_name"],
            "last_name": body["last_name"],
            "specialty": section["specialty"],
            "color": section["color"],
            "avatar_url": body["avatar_url"],
            "sort_order": body["sort_order"],
        }
    return factory


@pytest.fixture
def create_staff(api_client):
    """Factory: creates a staff card via API (GH #371 list matrix, С5).

    Complements ``create_master`` (which returns a masters-view dict):
    this one returns the STAFF card response as-is — ``master`` section
    (when requested via the ``master=`` override), ``position_ids``,
    account block included.

    Usage::
        staff = create_staff()
        staff = create_staff(first_name="Анна")
        staff = create_staff(master={"specialty": "скульптура", "color": "#222222"})
    """
    _counter = 0

    def factory(**overrides):
        nonlocal _counter
        _counter += 1
        payload = {
            "first_name": f"Test_{_counter}",
            "last_name": "Staff",
            **overrides,
        }
        resp = api_client.post("/api/v1/staff", json=payload)
        assert resp.status_code == 201, f"create_staff failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_specialty(api_client):
    """Factory: creates a specialty dictionary row via API (GH #599).

    Usage::

        spec = create_specialty()
        spec = create_specialty(title="Керамика")
    """
    _counter = 0

    def factory(title: str | None = None) -> dict:
        nonlocal _counter
        _counter += 1
        payload = {"title": title or f"Направление {_counter}"}
        resp = api_client.post("/api/v1/specialties", json=payload)
        assert resp.status_code == 201, (
            f"create_specialty failed: {resp.status_code}: {resp.text}"
        )
        return resp.json()

    return factory


@pytest.fixture
def default_specialty(api_client, create_specialty):
    """One default direction («Живопись») per test — the ``specialty_id``
    source for service payloads that don't care about the direction
    (GH #599: services reference the dictionary by id, not free text).

    Find-or-create: suites often seed their own «Живопись» row first
    (the title is unique case-insensitively — a blind POST would 409).
    """
    listed = api_client.get("/api/v1/specialties/all")
    assert listed.status_code == 200, listed.text
    for row in listed.json():
        if row["title"].lower() == "живопись":
            return row
    return create_specialty("Живопись")


@pytest.fixture
def create_service(api_client, default_specialty):
    """Factory: creates a service via API.

    Usage::

        service = create_service()
        service = create_service(title="Картина маслом", duration=150)
        service = create_service(specialty_id=other_specialty["id"])

    GH #599: the direction rides ``specialty_id`` (the shared
    ``default_specialty`` row unless overridden).
    """
    _counter = 0

    def factory(**overrides):
        nonlocal _counter
        _counter += 1
        payload = {
            "title": f"Test Service {_counter}",
            "description": "Test service description",
            "image_url": "https://example.com/test.jpg",
            "specialty_id": default_specialty["id"],
            "min_age": 6,
            "max_age": 99,
            "duration": 90,
            "record_info": "Bring apron",
            **overrides,
        }
        resp = api_client.post("/api/v1/services", json=payload)
        assert resp.status_code == 201, f"create_service failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_material(api_client):
    """Factory: creates a material via API (GH #371 list matrix).

    Usage::
        material = create_material()
        material = create_material(title="Холст", description="Прочный")
    """
    _counter = 0

    def factory(**overrides):
        nonlocal _counter
        _counter += 1
        payload = {
            "title": f"Test Material {_counter}",
            "description": "Test material description",
            **overrides,
        }
        resp = api_client.post("/api/v1/materials", json=payload)
        assert resp.status_code == 201, f"create_material failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_visitor(api_client, create_client):
    """Factory: creates a visitor via API (GH #371 list matrix).

    Composes the parent client (visitors require NOT NULL ``client_id``).
    Usage::
        visitor = create_visitor()
        visitor = create_visitor(name="Анна", age=30)
    """
    _counter = 0

    def factory(**overrides):
        nonlocal _counter
        _counter += 1
        client = create_client()
        payload = {
            "client_id": client["id"],
            "name": f"Test Visitor {_counter}",
            **overrides,
        }
        resp = api_client.post("/api/v1/visitors", json=payload)
        assert resp.status_code == 201, f"create_visitor failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_builtin_payment_methods():
    """Seed the THREE built-in payment methods (#913; the #850 fixture
    name kept — every payment suite opts in through it) — returns a
    factory whose dict carries the CARD method id.

    #913 split the former cashbox in two: every built-in is now an
    ACCOUNT plus a payment METHOD under the SAME fixed UUID (the #913
    migration convention — method UUID = account UUID = the former
    cashbox UUID), and the commission moved onto the method as a period.
    The built-ins are migration/seed data (the deterministic seed canon),
    so the per-test truncate wipes them; suites that POST payments
    through the ``method`` adapter (resolves ``cash/card/transfer`` by
    the method's ``legacy_code``) opt in via this factory. Each built-in
    method gets ONE percent/0 bp period dated far enough in the past to
    cover backdated test payments (mirrors the seed's one-period shape;
    0 bp → no commission row, the #850 built-in behavior). Used as
    an fk_map fixture by the generic-contract harnesses, so the protocol
    matches the ``create_*`` factories (callable → dict with ``"id"``).

    Fixed ids (mirrors of the migration / ``src/seed/seed.py``)::

        cash     b86e9bfe-1e0b-580b-a7d4-286a2e47f625  «Наличные»
        card     fee1289b-d6b8-5e88-8761-68a098e0d315  «Карта»
        transfer e061c273-a91e-50ad-8145-d6a7724ad3b1  «Перевод»
    """
    def factory() -> dict:
        for method_id, name, legacy_code in (
            ("b86e9bfe-1e0b-580b-a7d4-286a2e47f625", "Наличные", "cash"),
            ("fee1289b-d6b8-5e88-8761-68a098e0d315", "Карта", "card"),
            ("e061c273-a91e-50ad-8145-d6a7724ad3b1", "Перевод", "transfer"),
        ):
            query_db_params(
                "INSERT OR IGNORE INTO accounts (id, name, is_active,"
                " created_at, updated_at)"
                " VALUES (:id, :name, 1, datetime('now'), datetime('now'))",
                {"id": method_id, "name": name},
            )
            query_db_params(
                "INSERT OR IGNORE INTO payment_methods (id, account_id, name,"
                " legacy_code, show_to_client, client_description, is_active,"
                " created_at, updated_at)"
                " VALUES (:id, :id, :name, :code, 1, NULL, 1,"
                " datetime('now'), datetime('now'))",
                {"id": method_id, "name": name, "code": legacy_code},
            )
            query_db_params(
                "INSERT OR IGNORE INTO payment_method_commissions (id,"
                " payment_method_id, effective_from, commission_kind,"
                " commission_basis_points, commission_fixed_kopecks,"
                " created_at, updated_at)"
                " VALUES (:id, :mid, '2000-01-01', 'percent', 0, NULL,"
                " datetime('now'), datetime('now'))",
                {"id": f"commission-period-{legacy_code}", "mid": method_id},
            )
        return {"id": "fee1289b-d6b8-5e88-8761-68a098e0d315"}  # card — the default

    # Seed EAGERLY at fixture setup: declaring the dependency is enough —
    # suites that never call the factory themselves (``create_payment``
    # composes payloads with ``method=``, scope worlds POST inline) still
    # get the rows. The harness fk_map calls it again — a no-op re-seed
    # (INSERT OR IGNORE).
    factory()
    return factory


@pytest.fixture
def create_payment(api_client, create_record, create_builtin_payment_methods):
    """Factory: creates a payment via API (GH #371 list matrix).

    Composes the full record chain (payment requires ``record_id``); the
    contract needs a payment-method choice — the legacy ``method`` bridge
    resolves to the built-in method (seeded by
    ``create_builtin_payment_methods``).
    Usage::
        payment = create_payment()
        payment = create_payment(amount=1500, method="cash")
    """
    def factory(**overrides):
        record = create_record()
        payload = {
            "record_id": record["id"],
            "amount": 3000,
            "method": "card",
            **overrides,
        }
        resp = api_client.post("/api/v1/payments", json=payload)
        assert resp.status_code == 201, f"create_payment failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_visit(api_client, create_record):
    """Factory: creates a visit via API (GH #371 list matrix, Task 6).

    Composes the full record chain (a visit requires ``record_id``);
    the fresh record's default guest visit is NOT returned — only the
    newly posted one.
    Usage::
        visit = create_visit()
        visit = create_visit(price=1500, status="waiting")
    """
    def factory(**overrides):
        record = create_record()
        payload = {
            "record_id": record["id"],
            "price": 1000,
            "status": "waiting",
            **overrides,
        }
        resp = api_client.post("/api/v1/visits", json=payload)
        assert resp.status_code == 201, f"create_visit failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_audit_log():
    """Factory: inserts ONE journal row via direct SQL (GH #371 matrix, Task 7).

    The journal has NO write API (rows land exclusively via the
    accumulator inside ``@transactional``, GH #344 spec §4) — reading
    tests seed rows directly, mirroring the SQL precedent of
    ``test_api_audit_logs.py``. ``created_at`` defaults to a unique,
    strictly increasing microsecond-precision timestamp (fixed day +
    call counter) so ``created_at DESC`` stays stable; pass explicit
    ``created_at``/``user_id``/``action``/``entity``/``entity_id``
    overrides for filter scenarios (C7).

    Usage::
        row = create_audit_log()
        row = create_audit_log(action="update", entity="services",
                               created_at="2026-03-02 10:00:00.000000")
    """
    import json as _json
    import uuid as _uuid

    _counter = 0

    def factory(**overrides):
        nonlocal _counter
        _counter += 1
        row = {
            "user_id": None,
            "user_role": "admin",
            "action": "create",
            "entity": "clients",
            "entity_id": None,
            "entity_label": f"Row {_counter}",
            "changes": None,
            # Unique per call (counter in the microseconds) — the fixed
            # base day keeps DESC ordering deterministic across rows.
            "created_at": f"2026-03-01 12:00:00.{_counter:06d}",
            **overrides,
        }
        log_id = str(_uuid.uuid4())
        query_db_params(
            "INSERT INTO audit_logs (id, user_id, user_role, action, entity, "
            "entity_id, entity_label, changes, created_at) VALUES "
            "(:id, :uid, :role, :action, :entity, :eid, :elabel, :changes, :created)",
            {
                "id": log_id,
                "uid": row["user_id"],
                "role": row["user_role"],
                "action": row["action"],
                "entity": row["entity"],
                "eid": row["entity_id"],
                "elabel": row["entity_label"],
                "changes": (
                    _json.dumps(row["changes"])
                    if row["changes"] is not None
                    else None
                ),
                "created": row["created_at"],
            },
        )
        return {"id": log_id, **row}

    return factory


@pytest.fixture
def create_position(api_client):
    """Factory: creates a position via API (GH #371 list matrix).

    Usage::
        position = create_position()
        position = create_position(title="Старший мастер")
    """
    _counter = 0

    def factory(**overrides):
        nonlocal _counter
        _counter += 1
        payload = {
            "title": f"Test Position {_counter}",
            **overrides,
        }
        resp = api_client.post("/api/v1/positions", json=payload)
        assert resp.status_code == 201, f"create_position failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_location(api_client):
    """Factory: creates a location via API.

    Usage::

        location = create_location()
        location = create_location(title="Альпика", capacity=30)

    GH #708: every location carries a unique default link key
    (``test-studio-N``, per-test counter — the DB is wiped between tests).
    Tests about a location WITHOUT a key write
    ``create_location(short_title="", is_public=False)``.
    """
    _counter = 0

    def factory(**overrides):
        nonlocal _counter
        _counter += 1
        payload = {
            "title": f"Test Studio {_counter}",
            "short_title": f"test-studio-{_counter}",
            "address": f"Test Address {_counter}",
            "capacity": 20,
            **overrides,
        }
        resp = api_client.post("/api/v1/locations", json=payload)
        assert resp.status_code == 201, f"create_location failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_account(api_client):
    """Factory: creates an account via API (#913 — the renamed #850
    cashbox directory; the payment-method suites and the generic-contract
    fk_map resolve ``account_id`` through it).

    Usage::

        account = create_account()
        account = create_account(name="Расчётный счёт")
    """
    _counter = 0

    def factory(**overrides):
        nonlocal _counter
        _counter += 1
        payload = {
            "name": f"Тестовый счёт {_counter}",
            **overrides,
        }
        resp = api_client.post("/api/v1/accounts", json=payload)
        assert resp.status_code == 201, f"create_account failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_tag(api_client):
    """Factory: creates a tag via API. Uses UUID for unique tag value.

    Usage::

        tag = create_tag()
        tag = create_tag(title="beginner")
    """
    import uuid as _uuid

    def factory(**overrides):
        unique = _uuid.uuid4().hex[:8]
        payload = {
            "title": f"tag-{unique}",
            **overrides,
        }
        resp = api_client.post("/api/v1/tags", json=payload)
        assert resp.status_code == 201, f"create_tag failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_client(api_client):
    """Factory: creates a client via API. Uses UUID for unique phone.

    Usage::

        client = create_client()
        client = create_client(name="Анна", phone="+79990001122")
    """
    import uuid as _uuid

    def factory(**overrides):
        unique = _uuid.uuid4().hex[:6]
        payload = {
            "name": f"Client {unique}",
            "phone": f"+7999{_uuid.uuid4().hex[:7]}",
            "email": None,
            "channel": "telegram",
            **overrides,
        }
        resp = api_client.post("/api/v1/clients", json=payload)
        assert resp.status_code == 201, f"create_client failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_activity(api_client, create_master, create_service, create_location):
    """Factory: creates master + service + location + activity.

    This is a COMPOSABLE factory — it depends on create_master, create_service,
    create_location. Pytest resolves the chain automatically.

    Usage::

        activity = create_activity()
        activity = create_activity(capacity=5, is_private=True)

        from datetime import UTC, datetime, timedelta
        past = datetime.now(UTC) - timedelta(days=1)
        activity = create_activity(start=past)
    """
    def factory(**overrides):
        from datetime import UTC, datetime, timedelta

        master = create_master()
        service = create_service()
        location = create_location()
        start = overrides.pop("start", datetime.now(UTC) + timedelta(days=1))
        payload = {
            "master_id": master["id"],
            "service_id": service["id"],
            "location_id": location["id"],
            "start": start.isoformat(),
            "duration": 90,
            "capacity": 10,
            "is_private": False,
            **overrides,
        }
        resp = api_client.post("/api/v1/activities", json=payload)
        assert resp.status_code == 201, f"create_activity failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


@pytest.fixture
def create_record(api_client, create_activity, create_client):
    """Factory: creates activity + client + record with 1 visit.

    This is the TOP-LEVEL composable factory. It creates the full chain:
    master → service → location → activity → client → record → visit.

    Usage::

        record = create_record()
        record = create_record(comment="VIP client")
        record = create_record(visits=[
            {"price": 3500, "status": "waiting"},
            {"price": 2500, "status": "waiting"},
        ])
    """
    def factory(**overrides):
        activity = create_activity()
        client = create_client()
        payload = {
            "activity_id": activity["id"],
            "client_id": client["id"],
            "comment": "Test record",
            "visits": [{"name": "Гость", "price": 3500, "status": "waiting"}],
            **overrides,
        }
        resp = api_client.post("/api/v1/records", json=payload)
        assert resp.status_code == 201, f"create_record failed: {resp.status_code}: {resp.text}"
        return resp.json()
    return factory


# ─── User Factory (direct DB — no user API exists) ──────────────────────────

@pytest.fixture
def _user():
    """Create a user row directly in the DB (no user API endpoint).

    GH #319 §5.5: routes through ``insert_user`` — the User factory also
    creates the UserSettings defaults row (anomaly tests call
    ``delete_settings_row`` explicitly).
    """
    import uuid as _uuid

    phone = f"+7999{_uuid.uuid4().hex[:7]}"
    return insert_user(phone, "test", role="admin")


@pytest.fixture
def _create_activity_payload(api_client, create_master, create_service, create_location):
    """Factory: returns a raw payload dict for POST /api/v1/activities.

    Usage::

        payload = _create_activity_payload()
        resp = api_client.post("/api/v1/activities", json=payload)
    """
    def factory(**overrides):
        master = create_master()
        service = create_service()
        location = create_location()
        from datetime import UTC, datetime, timedelta
        start = overrides.pop("start", datetime.now(UTC) + timedelta(days=1))
        return {
            "master_id": master["id"],
            "service_id": service["id"],
            "location_id": location["id"],
            "start": start.isoformat(),
            "duration": 90,
            "capacity": 10,
            "is_private": False,
            **overrides,
        }
    return factory


# ─── DB Verification Helper ────────────────────────────────────────────────────

# ─── Phase 0 Fixtures (tariff_id round-trip) ─────────────────────────────────

@pytest.fixture
def sample_tariff():
    """Insert a tariff row directly via SQL (no tariff API exists yet)."""
    import uuid as _uuid

    tariff_id = f"tariff-{_uuid.uuid4().hex[:8]}"
    query_db(
        f"INSERT INTO tariffs (id, service_id, title, price, is_active, created_at, updated_at) "
        f"VALUES ('{tariff_id}', 'svc-placeholder', 'Adult', 3500, 1, datetime('now'), datetime('now'))"
    )
    return tariff_id


@pytest.fixture
def sample_record_with_visit(create_record):
    """Create a record with at least one visit (uses existing create_record factory).

    Returns the record dict from the API response.
    """
    return create_record()


@pytest.fixture
def sample_visit_with_tariff(sample_record_with_visit):
    """Create a record with a visit that has tariff_id set.

    Inserts tariff_id directly into the DB (column exists but ORM model
    doesn't expose it yet — this is the whole point of Phase 0).
    """
    record = sample_record_with_visit
    visit_id = record["visits"][0]["id"]
    tariff_id = f"tariff-{__import__('uuid').uuid4().hex[:8]}"
    query_db(
        f"INSERT INTO tariffs (id, service_id, title, price, is_active, created_at, updated_at) "
        f"VALUES ('{tariff_id}', 'svc-placeholder', 'Adult', 3500, 1, datetime('now'), datetime('now'))"
    )
    query_db(f"UPDATE visits SET tariff_id = '{tariff_id}' WHERE id = '{visit_id}'")
    return {"record": record, "visit_id": visit_id, "tariff_id": tariff_id}


@pytest.fixture
def sample_visit_no_tariff(create_record):
    """Create a record with a visit that has no tariff (tariff_id=None).

    Uses create_record factory — visits are created without tariff_id
    (column exists in DB, ORM model doesn't have it, default is NULL).
    """
    record = create_record()
    visit_id = record["visits"][0]["id"]
    return {"record": record, "visit_id": visit_id}


# ─── Phase 1: db_session + sample fixtures (record_visits domain tests) ────

@pytest.fixture
async def db_session(db_engine):
    """Function-scoped async session for direct ORM operations in domain tests.

    Shares the session-scoped db_engine (same test database) but creates a
    fresh session per test for isolation.
    """
    from sqlalchemy.ext.asyncio import async_sessionmaker

    session_factory = async_sessionmaker(db_engine, expire_on_commit=False)
    async with session_factory() as session:
        yield session
        await session.close()


@pytest.fixture
async def sample_record(api_client, db_session, default_specialty):
    """Create a Record with 2 named visits + 1 anonymous visit (visitor_id NULL),
    return ORM object. Same "3 seats" shape as the pre-#257 fixture
    (2 visits + anonym_visits=1), but in the unified visitor model.

    Used by test_recompute_record_seats.
    """
    import uuid as _uuid
    from datetime import UTC, datetime, timedelta

    from src.models.record import Record

    master = api_client.post("/api/v1/staff", json={
        "first_name": "Rec", "last_name": "Master",
        "master": {"specialty": "живопись", "color": "#5B8C7A"},
    }).json()
    service = api_client.post("/api/v1/services", json={
        "title": "Rec Service", "description": "Test", "image_url": "https://example.com/t.jpg",
        "specialty_id": default_specialty["id"], "min_age": 6, "max_age": 99, "duration": 90, "record_info": "test",
    }).json()
    location = api_client.post("/api/v1/locations", json={
        "title": "Rec Studio", "address": "Rec Address", "capacity": 20,
        # GH #708: a public studio needs a free latin link key.
        "short_title": "loc-rec",
    }).json()
    activity = api_client.post("/api/v1/activities", json={
        "master_id": master["id"], "service_id": service["id"],
        "location_id": location["id"],
        "start": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        "duration": 90, "capacity": 10, "is_private": False,
    }).json()
    client_obj = api_client.post("/api/v1/clients", json={
        "name": "Rec Client", "phone": f"+7999{_uuid.uuid4().hex[:7]}",
        "email": None, "channel": "telegram",
    }).json()

    record_resp = api_client.post("/api/v1/records", json={
        "activity_id": activity["id"],
        "client_id": client_obj["id"],
        "comment": "Test record for seats",
        "visits": [
            {"name": "Alice", "price": 3500, "status": "waiting"},
            {"name": "Bob", "price": 2500, "status": "waiting"},
        ],
    })
    assert record_resp.status_code == 201
    record_id = record_resp.json()["id"]

    # Add one anonymous visit directly in DB (visitor_id NULL — #257 model)
    await db_session.execute(
        text(
            "INSERT INTO visits (id, record_id, visitor_id, tariff_id, price,"
            " custom_price, status, created_at, updated_at)"
            " VALUES (:id, :record_id, NULL, NULL, 0, NULL, 'waiting',"
            " datetime('now'), datetime('now'))"
        ),
        {"id": str(_uuid.uuid4()), "record_id": record_id},
    )
    await db_session.commit()

    # Expire cached state and reload fresh ORM object
    db_session.expire_all()
    record = await db_session.get(Record, record_id)
    return record


@pytest.fixture
async def sample_record_with_visits(api_client, db_session, default_specialty):
    """Create a Record with active visits having different statuses.

    Creates 2 visits: one 'visited', one 'waiting'.
    Used by test_recompute_record_status_derives_from_visits.
    """
    import uuid as _uuid
    from datetime import UTC, datetime, timedelta

    from src.models.record import Record

    master = api_client.post("/api/v1/staff", json={
        "first_name": "St", "last_name": "Master",
        "master": {"specialty": "живопись", "color": "#5B8C7A"},
    }).json()
    service = api_client.post("/api/v1/services", json={
        "title": "St Service", "description": "Test", "image_url": "https://example.com/t.jpg",
        "specialty_id": default_specialty["id"], "min_age": 6, "max_age": 99, "duration": 90, "record_info": "test",
    }).json()
    location = api_client.post("/api/v1/locations", json={
        "title": "St Studio", "address": "St Address", "capacity": 20,
        # GH #708: a public studio needs a free latin link key.
        "short_title": "loc-st",
    }).json()
    activity = api_client.post("/api/v1/activities", json={
        "master_id": master["id"], "service_id": service["id"],
        "location_id": location["id"],
        "start": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        "duration": 90, "capacity": 10, "is_private": False,
    }).json()
    client_obj = api_client.post("/api/v1/clients", json={
        "name": "St Client", "phone": f"+7999{_uuid.uuid4().hex[:7]}",
        "email": None, "channel": "telegram",
    }).json()

    record_resp = api_client.post("/api/v1/records", json={
        "activity_id": activity["id"],
        "client_id": client_obj["id"],
        "comment": "Test record for status",
        "visits": [
            {"name": "Charlie", "price": 3500, "status": "visited"},
            {"name": "Diana", "price": 2500, "status": "waiting"},
        ],
    })
    assert record_resp.status_code == 201
    record_id = record_resp.json()["id"]

    record = await db_session.get(Record, record_id)
    return record


@pytest.fixture
async def sample_activity_with_capacity(api_client, db_session, default_specialty):
    """Create an Activity with capacity=10, no records. Capacity check should pass."""
    from datetime import UTC, datetime, timedelta

    from src.models.activity import Activity

    master = api_client.post("/api/v1/staff", json={
        "first_name": "Cap", "last_name": "Master",
        "master": {"specialty": "живопись", "color": "#5B8C7A"},
    }).json()
    service = api_client.post("/api/v1/services", json={
        "title": "Cap Service", "description": "Test", "image_url": "https://example.com/t.jpg",
        "specialty_id": default_specialty["id"], "min_age": 6, "max_age": 99, "duration": 90, "record_info": "test",
    }).json()
    location = api_client.post("/api/v1/locations", json={
        "title": "Cap Studio", "address": "Cap Address", "capacity": 20,
        # GH #708: a public studio needs a free latin link key.
        "short_title": "loc-cap",
    }).json()
    act_resp = api_client.post("/api/v1/activities", json={
        "master_id": master["id"], "service_id": service["id"],
        "location_id": location["id"],
        "start": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        "duration": 90, "capacity": 10, "is_private": False,
    })
    assert act_resp.status_code == 201
    activity_id = act_resp.json()["id"]

    activity = await db_session.get(Activity, activity_id)
    return activity


@pytest.fixture
async def sample_activity_at_capacity(api_client, db_session, default_specialty):
    """Create an Activity (capacity=1) with a record using all seats.

    Then check_activity_capacity(seats=1) should raise 409.
    """
    import uuid as _local_uuid
    from datetime import UTC, datetime, timedelta

    from src.models.activity import Activity

    master = api_client.post("/api/v1/staff", json={
        "first_name": "Full", "last_name": "Master",
        "master": {"specialty": "живопись", "color": "#FF0000"},
    }).json()
    service = api_client.post("/api/v1/services", json={
        "title": "Full Service", "description": "Test", "image_url": "https://example.com/t.jpg",
        "specialty_id": default_specialty["id"], "min_age": 6, "max_age": 99, "duration": 90, "record_info": "test",
    }).json()
    location = api_client.post("/api/v1/locations", json={
        "title": "Full Studio", "address": "Full Address", "capacity": 20,
        # GH #708: a public studio needs a free latin link key.
        "short_title": "loc-full",
    }).json()
    act_resp = api_client.post("/api/v1/activities", json={
        "master_id": master["id"], "service_id": service["id"],
        "location_id": location["id"],
        "start": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        "duration": 90, "capacity": 1, "is_private": False,
    })
    assert act_resp.status_code == 201
    activity_id = act_resp.json()["id"]

    # Create a client and record that fills the capacity
    client_obj = api_client.post("/api/v1/clients", json={
        "name": "Full Client", "phone": f"+7999{_local_uuid.uuid4().hex[:7]}",
        "email": None, "channel": "telegram",
    }).json()
    record_resp = api_client.post("/api/v1/records", json={
        "activity_id": activity_id,
        "client_id": client_obj["id"],
        "comment": "Full record",
        "visits": [{"name": "Guest", "price": 3500, "status": "waiting"}],
    })
    assert record_resp.status_code == 201

    activity = await db_session.get(Activity, activity_id)
    return activity


@pytest.fixture
async def sample_activity_zero_capacity(api_client, db_session, default_specialty):
    """Create an Activity with capacity=0 and NO records (GH #551, US-1:
    «0 = запись закрыта» — booking is closed even with zero occupied seats).

    Then check_activity_capacity(seats=1) should raise 409 instantly.
    GH #599 post-merge: service post switched to ``specialty_id`` FK.
    """
    from datetime import UTC, datetime, timedelta

    from src.models.activity import Activity

    master = api_client.post("/api/v1/staff", json={
        "first_name": "Zero", "last_name": "Master",
        "master": {"specialty": "живопись", "color": "#5B8C7A"},
    }).json()
    service = api_client.post("/api/v1/services", json={
        "title": "Zero Service", "description": "Test", "image_url": "https://example.com/t.jpg",
        "specialty_id": default_specialty["id"], "min_age": 6, "max_age": 99, "duration": 90, "record_info": "test",
    }).json()
    location = api_client.post("/api/v1/locations", json={
        "title": "Zero Studio", "address": "Zero Address", "capacity": 20,
        # GH #708: a public studio needs a free latin link key.
        "short_title": "loc-zero",
    }).json()
    act_resp = api_client.post("/api/v1/activities", json={
        "master_id": master["id"], "service_id": service["id"],
        "location_id": location["id"],
        "start": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        "duration": 90, "capacity": 0, "is_private": False,
    })
    assert act_resp.status_code == 201
    activity_id = act_resp.json()["id"]

    activity = await db_session.get(Activity, activity_id)
    return activity


@pytest.fixture
async def sample_visit(api_client, db_session, default_specialty):
    """Create a single active Visit ORM object with its parent Record + Activity.

    Returns the Visit ORM object (not a dict). Used by VisitService CRUD tests.
    """
    import uuid as _uuid
    from datetime import UTC, datetime, timedelta

    from src.models.visit import Visit

    master = api_client.post("/api/v1/staff", json={
        "first_name": "V", "last_name": "Master",
        "master": {"specialty": "живопись", "color": "#5B8C7A"},
    }).json()
    service = api_client.post("/api/v1/services", json={
        "title": "V Service", "description": "Test", "image_url": "https://example.com/t.jpg",
        "specialty_id": default_specialty["id"], "min_age": 6, "max_age": 99, "duration": 90, "record_info": "test",
    }).json()
    location = api_client.post("/api/v1/locations", json={
        "title": "V Studio", "address": "V Address", "capacity": 20,
        # GH #708: a public studio needs a free latin link key.
        "short_title": "loc-v",
    }).json()
    activity = api_client.post("/api/v1/activities", json={
        "master_id": master["id"], "service_id": service["id"],
        "location_id": location["id"],
        "start": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        "duration": 90, "capacity": 10, "is_private": False,
    }).json()
    client_obj = api_client.post("/api/v1/clients", json={
        "name": "V Client", "phone": f"+7999{_uuid.uuid4().hex[:7]}",
        "email": None, "channel": "telegram",
    }).json()

    record_resp = api_client.post("/api/v1/records", json={
        "activity_id": activity["id"],
        "client_id": client_obj["id"],
        "comment": "Visit test record",
        "visits": [{"name": "Solo", "price": 3000, "status": "waiting"}],
    })
    assert record_resp.status_code == 201
    record_id = record_resp.json()["id"]
    visit_id = record_resp.json()["visits"][0]["id"]

    db_session.expire_all()
    visit = await db_session.get(Visit, visit_id)
    return visit


@pytest.fixture
async def sample_visits(api_client, db_session, default_specialty):
    """Create a Record with 3 active Visit ORM objects. Returns list[Visit]."""
    import uuid as _uuid
    from datetime import UTC, datetime, timedelta

    from src.models.visit import Visit

    master = api_client.post("/api/v1/staff", json={
        "first_name": "Vs", "last_name": "Master",
        "master": {"specialty": "живопись", "color": "#5B8C7A"},
    }).json()
    service = api_client.post("/api/v1/services", json={
        "title": "Vs Service", "description": "Test", "image_url": "https://example.com/t.jpg",
        "specialty_id": default_specialty["id"], "min_age": 6, "max_age": 99, "duration": 90, "record_info": "test",
    }).json()
    location = api_client.post("/api/v1/locations", json={
        "title": "Vs Studio", "address": "Vs Address", "capacity": 20,
        # GH #708: a public studio needs a free latin link key.
        "short_title": "loc-vs",
    }).json()
    activity = api_client.post("/api/v1/activities", json={
        "master_id": master["id"], "service_id": service["id"],
        "location_id": location["id"],
        "start": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        "duration": 90, "capacity": 10, "is_private": False,
    }).json()
    client_obj = api_client.post("/api/v1/clients", json={
        "name": "Vs Client", "phone": f"+7999{_uuid.uuid4().hex[:7]}",
        "email": None, "channel": "telegram",
    }).json()

    record_resp = api_client.post("/api/v1/records", json={
        "activity_id": activity["id"],
        "client_id": client_obj["id"],
        "comment": "Visits test record",
        "visits": [
            {"name": "Guest1", "price": 1000, "status": "waiting"},
            {"name": "Guest2", "price": 2000, "status": "waiting"},
            {"name": "Guest3", "price": 3000, "status": "waiting"},
        ],
    })
    assert record_resp.status_code == 201
    record_id = record_resp.json()["id"]
    visit_ids = [v["id"] for v in record_resp.json()["visits"]]

    db_session.expire_all()
    visits = []
    for vid in visit_ids:
        v = await db_session.get(Visit, vid)
        assert v is not None, f"Visit {vid} not found"
        visits.append(v)
    return visits


# ─── Master test client (GH #263 T2) ────────────────────────────────────────


def insert_master_user(
    phone: str, password_hash: str, with_masters_row: bool = True
) -> dict:
    """Insert staff card (+ masters extension) + users row for a master (T2).

    Returns {id, phone, staff_id}. ``with_masters_row=False`` → staff card
    WITHOUT the masters extension (empty-scope master). Real masters row →
    the scoped case: ``master_key = staff_id``.
    """
    import uuid as _uuid

    staff_id = f"staff-{_uuid.uuid4().hex[:8]}"
    query_db_params(
        "INSERT OR IGNORE INTO staff (id, first_name, last_name, "
        "sort_order, is_active, created_at, updated_at) "
        "VALUES (:id, 'Тест', 'Мастеров', 0, 1, "
        "datetime('now'), datetime('now'))",
        {"id": staff_id},
    )
    if with_masters_row:
        query_db_params(
            "INSERT OR IGNORE INTO masters (staff_id, color, "
            "is_active, created_at, updated_at) "
            "VALUES (:id, '#5B8C7A', 1, "
            "datetime('now'), datetime('now'))",
            {"id": staff_id},
        )
    user = insert_user(phone, password_hash, role="master", master_id=staff_id)
    return {**user, "staff_id": staff_id}


@pytest.fixture
def make_master(app, _admin_hash):
    """Factory: a scoped master user + a logged-in TestClient for it.

    Usage::

        master = make_master()                    # scoped master (real key)
        master["client"].get("/api/v1/records")   # master's own view
        master["staff_id"]                        # = master_key = activities.master_id

    Creating a purpose-built master (not the seed one) keeps tests
    self-contained: the suite composes its own activities/records via
    ``create_activity(master_id=master["staff_id"], ...)``.
    """
    import uuid as _uuid

    from src.auth.passwords import hash_password

    def factory(phone: str | None = None, with_masters_row: bool = True) -> dict:
        phone = phone or f"+7999{99000000 + _uuid.uuid4().int % 999999:08d}"
        password = "master-scope-1"
        row = insert_master_user(
            phone,
            hash_password(password),
            with_masters_row=with_masters_row,
        )
        c = TestClient(app)
        resp = c.post(
            "/api/v1/auth/login", json={"phone": phone, "password": password}
        )
        assert resp.status_code == 200, f"master login failed: {resp.text}"
        return {**row, "client": c}

    return factory


def query_db(sql: str) -> list[dict]:
    """Execute SQL against the test database.

    Usage::

        rows = query_db("SELECT is_active FROM masters WHERE id='...'")
        assert rows[0]["is_active"] == 0  # SQLite stores bool as 0/1
    """
    conn = sqlite3.connect(_db_file.name)
    try:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(sql).fetchall()
        conn.commit()  # required: Python 3.12+ no longer auto-commits on close()
        return [dict(r) for r in rows]
    finally:
        # try/finally: a failed statement (e.g. IntegrityError) must NOT
        # leak the connection with an open write — that poisons the whole
        # session with "database is locked" (one-writer WAL).
        conn.close()


def query_db_params(sql: str, params: dict | None = None) -> None:
    """Execute a parameterized WRITE against the test database (no results).

    The bound-parameter variant of ``query_db`` for writes: values never
    splice into the SQL text (GH #263 review — suites were re-importing a
    private helper for exactly this). Usage::

        query_db_params(
            "INSERT INTO staff (id, first_name) VALUES (:id, :name)",
            {"id": staff_id, "name": "Ольга"},
        )
    """
    conn = sqlite3.connect(_db_file.name)
    try:
        conn.execute(sql, params or {})
        conn.commit()  # required: Python 3.12+ no longer auto-commits on close()
    finally:
        conn.close()


def insert_user(
    phone: str,
    password_hash: str | None,  # #499: client accounts are passwordless (NULL hash)
    role: str | None = "admin",
    master_id: str | None = None,
    client_id: str | None = None,
) -> dict:
    """Insert a users row directly (no user-creation API exists).

    Shared by the GH #247 auth suites (test_auth_api, test_auth_guards,
    test_events_sse) — the ``_user`` fixture pattern as a plain helper so
    each suite controls uniqueness/role itself. Returns {id, phone}.

    #611: ``users`` no longer carries ``staff_id``/``client_id`` — the
    identity links live on the cards (``staff.user_id`` /
    ``clients.user_id``). ``master_id=`` keeps its name as a compat alias
    (it links the NEW user onto that staff card), and ``client_id=``
    links the user onto a client card the same way. ``role`` carries
    staff roles only (admin/master); NULL is the client-only persona.

    GH #319 §5.5: the User factory also creates the UserSettings defaults
    row (via the shared core ``insert_defaults`` — no second creation
    path). Tests that need the anomaly «user without a row» delete it
    explicitly (``delete_settings_row``).

    Usage::

        from tests.conftest import insert_user
        user = insert_user("+7999...", hash_password("pw"), "master")
    """
    import uuid as _uuid

    user_id = str(_uuid.uuid4())
    conn = sqlite3.connect(_db_file.name)
    try:
        conn.execute(
            "INSERT INTO users (id, phone, password_hash, role, "
            "email_is_confirmed, phone_is_confirmed, is_active, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, 0, 0, 1, datetime('now'), datetime('now'))",
            (user_id, phone, password_hash, role),
        )
        if master_id is not None:
            conn.execute(
                "UPDATE staff SET user_id = ? WHERE id = ?", (user_id, master_id),
            )
        if client_id is not None:
            conn.execute(
                "UPDATE clients SET user_id = ? WHERE id = ?", (user_id, client_id),
            )
        conn.commit()
    finally:
        conn.close()
    _ensure_settings_row(user_id)
    return {"id": user_id, "phone": phone}


def delete_settings_row(user_id: str) -> None:
    """GH #319 §5.5 explicit anomaly: remove the factory-created
    UserSettings row for tests that need «user without a row» (e.g. the
    get-or-create / 404 contract tests). Usage::

        user = insert_user(...)
        delete_settings_row(user["id"])
    """
    query_db_params(
        "DELETE FROM user_settings WHERE user_id = :uid", {"uid": user_id}
    )


def _ensure_settings_row(user_id: str) -> None:
    """GH #319 §5.5: create the user's UserSettings defaults row via the
    shared core ``UserSettingsService.insert_defaults`` (the ONE creation
    path — scenario, seed and factory all reuse it).

    Loop-safe (the GH #247 T6 ``api_client`` note): some suites resolve
    fixtures from inside a running event loop (``request.getfixturevalue``)
    and async tests call ``insert_user`` directly — where ``asyncio.run``
    would raise, the coroutine runs on a worker thread with its own loop.
    """
    from src.db import db_manager
    from src.services.user_settings import UserSettingsService

    async def _insert() -> None:
        async with db_manager.async_session() as session:
            await UserSettingsService.insert_defaults(session, user_id)
            await session.commit()

    try:
        asyncio.get_running_loop()
    except RuntimeError:
        asyncio.run(_insert())
    else:
        import concurrent.futures

        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pool.submit(asyncio.run, _insert()).result()
