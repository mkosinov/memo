"""GH #765 records (activity_id, status) composite index — migration tests.

The public-activities list (#765) probes records via a correlated EXISTS
(``Record.activity_id == Activity.id AND Record.status IN ACTIVE_RECORD_STATUSES``);
EXPLAIN QUERY PLAN showed a full ``SCAN records`` per activity row — the
composite index turns it into an index seek. The migration adds it to
existing databases; the model ``__table_args__`` carries the same index so
fresh ``create_all`` databases get it too. Mirrors the records.source
migration-test precedent (tmp-file DB, ``pure_unit``, dynamic head).
"""
from pathlib import Path

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine
from sqlalchemy import inspect as sa_inspect

import src.models  # noqa: F401 — register models with Base.metadata
from alembic import command
from src.db.base import Base

BACKEND_DIR = Path(__file__).resolve().parents[1]

INDEX_NAME = "ix_records_activity_id_status"

# Revision right BEFORE the index migration (the new migration's parent).
LEGACY_REVISION = "a7b3c9d1e5f2"

HEAD_REVISION = ScriptDirectory(
    str(BACKEND_DIR / "alembic")
).get_current_head()

pytestmark = pytest.mark.pure_unit  # own tmp-file DB; the session DB is untouched


def _cfg(db_path: Path) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _record_indexes(db_path: Path) -> set[str]:
    engine = create_engine(f"sqlite:///{db_path}")
    try:
        names = {ix["name"] for ix in sa_inspect(engine).get_indexes("records")}
    finally:
        engine.dispose()
    return names


class TestRecordsActivityIdStatusIndexMigration:
    def test_upgrade_creates_the_composite_index(self, tmp_path: Path) -> None:
        db = tmp_path / "records_index.db"
        command.upgrade(_cfg(db), LEGACY_REVISION)
        assert INDEX_NAME not in _record_indexes(db)

        command.upgrade(_cfg(db), HEAD_REVISION)

        assert INDEX_NAME in _record_indexes(db)
        engine = create_engine(f"sqlite:///{db}")
        try:
            cols = next(
                ix["column_names"]
                for ix in sa_inspect(engine).get_indexes("records")
                if ix["name"] == INDEX_NAME
            )
        finally:
            engine.dispose()
        assert cols == ["activity_id", "status"]

    def test_downgrade_drops_the_index(self, tmp_path: Path) -> None:
        db = tmp_path / "records_index_down.db"
        command.upgrade(_cfg(db), HEAD_REVISION)
        assert INDEX_NAME in _record_indexes(db)

        command.downgrade(_cfg(db), LEGACY_REVISION)

        assert INDEX_NAME not in _record_indexes(db)

    def test_base_schema_carries_the_index_for_fresh_databases(
        self, tmp_path: Path
    ) -> None:
        """Fresh ``create_all`` databases (dev/test seeds) get the same index."""
        declared = Base.metadata.tables["records"].indexes
        assert INDEX_NAME in {ix.name for ix in declared}

        db = tmp_path / "records_index_create_all.db"
        engine = create_engine(f"sqlite:///{db}")
        try:
            Base.metadata.create_all(engine)
            assert INDEX_NAME in _record_indexes(db)
        finally:
            engine.dispose()
