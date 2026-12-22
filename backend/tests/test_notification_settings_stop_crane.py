"""Stop-crane settings vertical tests (#818, spec §3.5).

Covers the data-layer dispatch only (model + migration + repo/service
in ``src.notification.settings``; API/worker wiring is a later dispatch):

* the ``c6e2a0b8d4f8`` migration creates the ``notification_settings``
  singleton and seeds the single row with ``sending_paused = true``
  (the first deploy ships with sending OFF); the server default is
  true; the downgrade to the explicit parent id drops the table and a
  re-upgrade re-seeds it;
* the accessors: a missing row (the autouse ``reset_db`` truncate wipes
  the seeded row) re-seeds defensively to PAUSED — the subsystem never
  silently flips to sending; reads reflect the stored value; a write
  flips the flag and a fresh session sees it; repeated reads/writes
  keep exactly ONE row (the singleton PK contract).
"""

from pathlib import Path
from typing import Any

import pytest
import sqlalchemy as sa
from alembic.config import Config
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import async_sessionmaker

import src.models  # noqa: F401 — registers all models incl. src.notification
from alembic import command
from src.notification.models import NotificationSettings
from src.notification.settings import (
    get_sending_paused,
    get_settings,
    set_sending_paused,
)

BACKEND_DIR = Path(__file__).resolve().parents[1]

#: The stop-crane migration's parent — the #817 recipients head.
SETTINGS_PARENT = "b7e8a2c4d6f8"


def _alembic_config(db_url: str) -> Config:
    """Alembic config bound to a temp DB (same overrides as src/db/migrate.py)."""
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", db_url)
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _engine(url: str) -> Engine:
    """Engine with ``PRAGMA foreign_keys=ON`` on every connection (the
    shared helper idiom of test_notification_migration.py)."""
    engine = create_engine(url)

    @event.listens_for(engine, "connect")
    def _fk_on(dbapi_connection: Any, connection_record: Any) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    return engine


def _scalar(url: str, sql: str) -> Any:
    engine = _engine(url)
    try:
        with engine.connect() as conn:
            return conn.execute(sa.text(sql)).scalar()
    finally:
        engine.dispose()


# ── the migration (own tmp-file DB; the session DB is untouched) ──────────────


@pytest.fixture(scope="module")
def upgraded_url(tmp_path_factory) -> str:
    """Clean DB taken to head once; read-only checks share it."""
    db_file = tmp_path_factory.mktemp("settings_migration") / "upgraded.db"
    url = f"sqlite:///{db_file}"
    command.upgrade(_alembic_config(url), "head")
    return url


@pytest.mark.pure_unit
class TestStopCraneMigration:
    def test_table_created_and_row_seeded_paused(self, upgraded_url: str) -> None:
        """The singleton row exists right after the migration and carries
        the paused default — the first deploy ships with sending OFF."""
        tables = set(sa.inspect(_engine(upgraded_url)).get_table_names())
        assert "notification_settings" in tables
        assert _scalar(upgraded_url, "SELECT COUNT(*) FROM notification_settings") == 1
        assert _scalar(
            upgraded_url, "SELECT sending_paused FROM notification_settings WHERE id = 1"
        ) in (1, True)

    def test_server_default_is_true(self, upgraded_url: str) -> None:
        engine = _engine(upgraded_url)
        try:
            with engine.connect() as conn:
                dflt = conn.execute(
                    sa.text(
                        "SELECT dflt_value FROM pragma_table_info('notification_settings')"
                        " WHERE name = 'sending_paused'"
                    )
                ).scalar()
        finally:
            engine.dispose()
        assert dflt in ("1", "true"), f"sending_paused server default drifted: {dflt!r}"

    def test_roundtrip(self, tmp_path: Path) -> None:
        """Downgrade to the EXPLICIT parent id drops the table; a
        re-upgrade re-seeds the paused row (never a relative «-1» — the
        test_notification_migration.py canon)."""
        db_file = tmp_path / "settings_roundtrip.db"
        url = f"sqlite:///{db_file}"
        cfg = _alembic_config(url)

        command.upgrade(cfg, "head")
        assert _scalar(url, "SELECT COUNT(*) FROM notification_settings") == 1

        command.downgrade(cfg, SETTINGS_PARENT)
        tables = set(sa.inspect(_engine(url)).get_table_names())
        assert "notification_settings" not in tables

        command.upgrade(cfg, "head")
        assert _scalar(url, "SELECT COUNT(*) FROM notification_settings") == 1
        assert _scalar(
            url, "SELECT sending_paused FROM notification_settings WHERE id = 1"
        ) in (1, True)


# ── the repo/service accessors (shared session DB, reset_db per test) ─────────


class TestSettingsAccessors:
    async def _row_count(self, db_engine) -> int:
        """Row count through a FRESH session — bypasses the caller's
        identity map so the count is the DB's truth."""
        factory = async_sessionmaker(db_engine, expire_on_commit=False)
        async with factory() as session:
            return await session.scalar(
                select(func.count()).select_from(NotificationSettings)
            )

    async def test_missing_row_reseeds_to_paused(self, db_session, db_engine) -> None:
        """The autouse reset_db truncate wiped the seeded row: the first
        read re-seeds defensively and answers PAUSED — never «sending».
        The re-seed lands on commit (the transaction owner commits, the
        accessor flushes)."""
        assert await get_sending_paused(db_session) is True
        await db_session.commit()
        assert await self._row_count(db_engine) == 1

    async def test_read_reflects_stored_value(self, db_session) -> None:
        """A stored ``false`` is read back as ``false`` — the accessor
        reports the row, not the default."""
        db_session.add(NotificationSettings(id=1, sending_paused=False))
        await db_session.commit()
        assert await get_sending_paused(db_session) is False

    async def test_write_flips_and_fresh_session_sees_it(
        self, db_session, db_engine
    ) -> None:
        """set_sending_paused flips the flag; the new state is visible to
        a fresh session after the caller's commit (the accessor itself
        only flushes — the transaction owner commits)."""
        assert await set_sending_paused(db_session, False) is False
        await db_session.commit()

        factory = async_sessionmaker(db_engine, expire_on_commit=False)
        async with factory() as fresh:
            assert await get_sending_paused(fresh) is False

        assert await set_sending_paused(db_session, True) is True
        await db_session.commit()
        async with factory() as fresh:
            assert await get_sending_paused(fresh) is True

    async def test_repeated_access_keeps_single_row(self, db_session, db_engine) -> None:
        """Repeated reads and writes (each re-checking the row) never
        create a second row — the singleton PK contract."""
        for _ in range(3):
            await get_sending_paused(db_session)
            await set_sending_paused(db_session, False)
        await db_session.commit()
        assert await self._row_count(db_engine) == 1
        # the returned settings row is the singleton, always id = 1
        row = await get_settings(db_session)
        assert row.id == 1
