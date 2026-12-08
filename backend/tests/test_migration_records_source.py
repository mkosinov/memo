"""GH #761 records.source — migration tests (the tariff_type precedent).

The migration adds a NOT NULL ``source`` column (String(20),
server_default ``"staff"``): every row that existed before — staff
bookings, reference imports — reads back as ``staff``. The step sits
under a ``_column_exists`` guard: a re-run against a DB that already has
the column is a no-op.
"""
from pathlib import Path

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

from alembic import command

BACKEND_DIR = Path(__file__).resolve().parents[1]

# Revision right BEFORE the #761 source column (the new migration's parent).
LEGACY_REVISION = "c1d2e3f4a5b6"

HEAD_REVISION = ScriptDirectory(
    str(BACKEND_DIR / "alembic")
).get_current_head()

pytestmark = pytest.mark.pure_unit  # own tmp-file DB; the session DB is untouched

_INSERT_RECORD = (
    "INSERT INTO records (id, activity_id, client_id, status, seats,"
    " comment, custom_price, notify, created_at, updated_at)"
    " VALUES ('r1', 'a1', NULL, 'waiting', 1, NULL, NULL, 0,"
    " datetime('now'), datetime('now'))"
)


def _cfg(db_path: Path) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _run(db_path: Path, sql: str) -> None:
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        conn.execute(text(sql))
    engine.dispose()


def _seed_activity(db_path: Path) -> None:
    """Seed the records FK chain (staff/masters/specialties/services/
    locations/activity 'a1') — the ``_seed_record_chain`` pattern of
    test_audit_explicit.py: the global src.db listener keeps
    ``PRAGMA foreign_keys=ON`` for every SQLite engine in the process,
    so the raw ``_INSERT_RECORD`` needs its parents to exist."""
    statements = (
        "INSERT INTO staff (id, first_name, last_name, sort_order, is_active,"
        " created_at, updated_at) VALUES ('m-src', 'А', 'Б', 0, 1,"
        " datetime('now'), datetime('now'))",
        "INSERT INTO masters (staff_id, color, is_active,"
        " created_at, updated_at) VALUES ('m-src', '#5B8C7A', 1,"
        " datetime('now'), datetime('now'))",
        "INSERT INTO specialties (id, title, created_at, updated_at)"
        " VALUES ('spec-src', 'Живопись', datetime('now'), datetime('now'))",
        "INSERT INTO services (id, title, description, image_url, specialty_id,"
        " min_age, duration, record_info, is_active, created_at, updated_at)"
        " VALUES ('svc-src', 'Услуга', 'о', 'https://e.com/x.jpg',"
        " 'spec-src', 6, 90, 'и', 1, datetime('now'), datetime('now'))",
        "INSERT INTO locations (id, title, capacity, sort_order, is_active,"
        " created_at, updated_at) VALUES ('loc-src', 'Студия', 20, 0, 1,"
        " datetime('now'), datetime('now'))",
        "INSERT INTO activities (id, master_id, service_id, location_id,"
        " start, duration, capacity, is_private, created_at, updated_at)"
        " VALUES ('a1', 'm-src', 'svc-src', 'loc-src',"
        " datetime('now', '+1 day'), 90, 10, 0, datetime('now'),"
        " datetime('now'))",
    )
    for sql in statements:
        _run(db_path, sql)


def _columns(db_path: Path, table: str) -> list[str]:
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        cols = [row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))]
    engine.dispose()
    return cols


def _source_of(db_path: Path, record_id: str) -> str | None:
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        value = conn.execute(
            text("SELECT source FROM records WHERE id = :id"), {"id": record_id}
        ).scalar_one()
    engine.dispose()
    return value


class TestRecordsSourceMigration:
    def test_existing_row_reads_back_as_staff(self, tmp_path: Path) -> None:
        db = tmp_path / "records_source.db"
        command.upgrade(_cfg(db), LEGACY_REVISION)
        _seed_activity(db)
        _run(db, _INSERT_RECORD)
        assert "source" not in _columns(db, "records")

        command.upgrade(_cfg(db), HEAD_REVISION)

        assert "source" in _columns(db, "records")
        assert _source_of(db, "r1") == "staff"

    def test_new_row_without_source_gets_the_default(self, tmp_path: Path) -> None:
        db = tmp_path / "records_source_default.db"
        command.upgrade(_cfg(db), HEAD_REVISION)
        _seed_activity(db)
        _run(db, _INSERT_RECORD)
        assert _source_of(db, "r1") == "staff"

    def test_column_is_not_null_with_the_default(self, tmp_path: Path) -> None:
        db = tmp_path / "records_source_not_null.db"
        command.upgrade(_cfg(db), HEAD_REVISION)
        engine = create_engine(f"sqlite:///{db}")
        with engine.begin() as conn:
            row = conn.execute(text(
                "SELECT [notnull], dflt_value FROM pragma_table_info('records')"
                " WHERE name = 'source'"
            )).one()
        engine.dispose()
        assert tuple(row) == (1, "'staff'")

    def test_downgrade_drops_the_column(self, tmp_path: Path) -> None:
        db = tmp_path / "records_source_down.db"
        command.upgrade(_cfg(db), HEAD_REVISION)
        command.downgrade(_cfg(db), LEGACY_REVISION)
        assert "source" not in _columns(db, "records")
