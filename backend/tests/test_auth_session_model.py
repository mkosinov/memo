"""GH #247 §3.3: Session ORM model + user-lock columns.

Model-level tests (repo precedent: tests/test_models.py — in-memory engine,
create_all, round-trip). Covers:
- lifetime constants (idle 7d, absolute cap 30d, extension throttle 1h);
- ``new_session(user_id, audience)`` factory: urlsafe token, deadlines computed;
- Session persistence round-trip (token is the PK, user_id FK indexed);
- the three lock-ladder columns on User (§2.11) — defaults only; the ladder
  LOGIC is Task 4 and is deliberately not tested here.
"""

import os
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import create_engine, event, inspect
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as ORMSession

from src.auth.session import (
    ABSOLUTE_CAP,
    EXTENSION_THROTTLE,
    IDLE_WINDOW,
    Session,
    SessionAudience,
    new_session,
)
from src.db.base import Base
from src.models import User
from src.util.utc import utc_now

pytestmark = pytest.mark.unit


def _make_engine():
    """In-memory SQLite engine with FK support (test_models.py pattern)."""
    engine = create_engine("sqlite:///:memory:")

    @event.listens_for(engine, "connect")
    def set_sqlite_pragma(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    return engine


class TestConstants:
    """Lifetime constants live in the auth package (G1b decision)."""

    def test_idle_window_7_days(self) -> None:
        assert timedelta(days=7) == IDLE_WINDOW

    def test_absolute_cap_30_days(self) -> None:
        assert timedelta(days=30) == ABSOLUTE_CAP

    def test_extension_throttle_1_hour(self) -> None:
        assert timedelta(hours=1) == EXTENSION_THROTTLE


class TestNewSessionFactory:
    """``new_session(user_id, audience)`` builds a Session with token + deadlines."""

    def test_token_is_urlsafe_43_chars(self) -> None:
        s = new_session("user-1", SessionAudience.STAFF)
        # secrets.token_urlsafe(32) → 32 bytes → 43 urlsafe chars (pads String(64))
        assert len(s.token) == 43
        assert all(c.isalnum() or c in "-_" for c in s.token)

    def test_tokens_are_unique(self) -> None:
        assert (
            new_session("user-1", SessionAudience.STAFF).token
            != new_session("user-1", SessionAudience.STAFF).token
        )

    def test_deadlines_computed(self) -> None:
        before = utc_now()
        s = new_session("user-1", SessionAudience.STAFF)
        after = utc_now()
        assert before <= s.created_at <= after
        assert s.last_extended_at == s.created_at
        assert s.idle_deadline == s.last_extended_at + IDLE_WINDOW
        assert s.absolute_deadline == s.created_at + ABSOLUTE_CAP

    def test_user_id_set(self) -> None:
        assert new_session("u-123", SessionAudience.STAFF).user_id == "u-123"


class TestSessionPersistence:
    """Session round-trips with token as PK; user_id indexed; no soft-delete."""

    def _session_with_user(self, orm: ORMSession) -> User:
        u = User(phone="+79001234567", password_hash="h", role="admin")
        orm.add(u)
        orm.flush()
        return u

    def test_round_trip(self):
        engine = _make_engine()
        Base.metadata.create_all(engine)
        with ORMSession(engine) as orm:
            u = self._session_with_user(orm)
            s = new_session(u.id, SessionAudience.STAFF)
            orm.add(s)
            orm.flush()

            fetched = orm.get(Session, s.token)
            assert fetched is not None
            assert fetched.user_id == u.id
            assert fetched.created_at == s.created_at
            assert fetched.last_extended_at == s.last_extended_at
            assert fetched.idle_deadline == s.idle_deadline
            assert fetched.absolute_deadline == s.absolute_deadline

    def test_token_is_primary_key(self):
        engine = _make_engine()
        Base.metadata.create_all(engine)
        cols = {c["name"]: c for c in inspect(engine).get_columns("sessions")}
        assert cols["token"].get("primary_key")  # SQLite reports PK as 1

    def test_user_id_indexed(self):
        engine = _make_engine()
        Base.metadata.create_all(engine)
        idx_cols = [
            tuple(idx["column_names"])
            for idx in inspect(engine).get_indexes("sessions")
        ]
        assert ("user_id",) in idx_cols

    def test_hard_delete_no_is_active(self):
        """Sessions are hard-deleted rows — no soft-delete flag (§2.2)."""
        assert not hasattr(Session, "is_active")

    def test_multiple_sessions_per_user(self):
        engine = _make_engine()
        Base.metadata.create_all(engine)
        with ORMSession(engine) as orm:
            u = self._session_with_user(orm)
            s1, s2 = (
                new_session(u.id, SessionAudience.STAFF),
                new_session(u.id, SessionAudience.STAFF),
            )
            orm.add_all([s1, s2])
            orm.flush()
            assert orm.get(Session, s1.token) is not None
            assert orm.get(Session, s2.token) is not None


class TestSessionRegisteredInModelsMetadata:
    """Importing src.models registers Session with Base.metadata.

    seed.py creates dev/E2E schema via ``Base.metadata.create_all``
    (on a wiped DB ``run_alembic_upgrade`` only stamps head —
    src/db/migrate.py:57-62), so a missing registration silently
    omits the ``sessions`` table in dev and e2e (review blocker).
    """

    def test_import_src_models_registers_sessions(self):
        import subprocess
        import sys

        probe = (
            "import src.models\n"
            "from src.db.base import Base\n"
            "assert 'sessions' in Base.metadata.tables, Base.metadata.tables.keys()\n"
            "print('OK')\n"
        )
        result = subprocess.run(
            [sys.executable, "-c", probe],
            capture_output=True, text=True, cwd=Path(__file__).resolve().parents[1],
        )
        assert result.returncode == 0, result.stderr
        assert "OK" in result.stdout

    def test_create_all_after_importing_src_models_creates_sessions(self):
        import subprocess
        import sys
        import tempfile

        db = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
        db.close()
        probe = (
            "import src.models\n"
            "from sqlalchemy import create_engine, inspect\n"
            "from src.db.base import Base\n"
            f"e = create_engine('sqlite:///{db.name}')\n"
            "Base.metadata.create_all(e)\n"
            "assert 'sessions' in inspect(e).get_table_names()\n"
            "print('OK')\n"
        )
        try:
            result = subprocess.run(
                [sys.executable, "-c", probe],
                capture_output=True, text=True, cwd=Path(__file__).resolve().parents[1],
            )
            assert result.returncode == 0, result.stderr
            assert "OK" in result.stdout
        finally:
            os.unlink(db.name)


class TestAudienceColumn:
    """#611: ``sessions.audience`` — required by the DB, CHECK-guarded.

    The DB contract itself is proven by the migration tests
    (tests/domain_events/test_persona_migration.py); these are the
    ORM-level counterparts: ``create_all`` (dev/E2E seed path) must
    produce the same shape, and :func:`new_session` stamps the
    audience the caller states explicitly (no default — Task 2).
    """

    def test_audience_required_by_db(self):
        engine = _make_engine()
        Base.metadata.create_all(engine)
        cols = {c["name"]: c for c in inspect(engine).get_columns("sessions")}
        assert "audience" in cols, "sessions.audience missing from create_all"
        assert cols["audience"]["nullable"] is False, "audience must be NOT NULL"

    def test_null_audience_rejected_by_db(self):
        engine = _make_engine()
        Base.metadata.create_all(engine)
        with ORMSession(engine) as orm:
            u = User(phone="+79001234560", password_hash="h", role="admin")
            orm.add(u)
            orm.flush()
            raw = Session(
                token="no-audience-token", user_id=u.id,
                created_at=utc_now(), last_extended_at=utc_now(),
                idle_deadline=utc_now(), absolute_deadline=utc_now(),
            )
            orm.add(raw)
            with pytest.raises(IntegrityError):
                orm.flush()

    def test_audience_check_constraint_present(self):
        engine = _make_engine()
        Base.metadata.create_all(engine)
        checks = {
            c["name"]: c["sqltext"]
            for c in inspect(engine).get_check_constraints("sessions")
        }
        assert "ck_sessions_audience" in checks, checks
        assert "staff" in checks["ck_sessions_audience"]
        assert "client" in checks["ck_sessions_audience"]

    def test_new_session_stamps_staff_audience(self):
        assert new_session("u-1", SessionAudience.STAFF).audience == "staff"

    def test_new_session_stamps_client_audience(self):
        assert (
            new_session("u-1", SessionAudience.CLIENT).audience == "client"
        )


class TestUserLockColumns:
    """§2.11 ladder STATE columns on users; logic is Task 4, defaults only."""

    def test_defaults(self):
        engine = _make_engine()
        Base.metadata.create_all(engine)
        with ORMSession(engine) as orm:
            u = User(phone="+79001234568", password_hash="h", role="admin")
            orm.add(u)
            orm.flush()
            fetched = orm.get(User, u.id)
            assert fetched.failed_login_attempts == 0
            assert fetched.lock_level == 0
            assert fetched.locked_until is None

    def test_values_persist(self):
        engine = _make_engine()
        Base.metadata.create_all(engine)
        until = datetime(2026, 9, 10, 12, 0, 0)
        with ORMSession(engine) as orm:
            u = User(
                phone="+79001234569", password_hash="h", role="admin",
                failed_login_attempts=3, lock_level=1, locked_until=until,
            )
            orm.add(u)
            orm.flush()
            fetched = orm.get(User, u.id)
            assert fetched.failed_login_attempts == 3
            assert fetched.lock_level == 1
            assert fetched.locked_until == until
