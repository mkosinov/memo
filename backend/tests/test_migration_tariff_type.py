"""GH #676/#678 tariffs.tariff_type — migration + backfill tests.

The migration adds a NOT NULL ``tariff_type`` column (String(10),
server_default ``"group"``) to ``tariffs`` and backfills existing rows by
their title: EXACT match (case-insensitive, edge-trimmed,
``lower(trim(title))``) of «индивидуальный» → ``individual``; everything
else — «Взрослый», prefixed titles (e.g. «Индивидуальный тур») — stays
``group``. Covers soft-deleted rows too (no ``is_active`` filter).

Both steps (add column + backfill) sit under the ``_column_exists``
guard: a re-run against a DB that already has the column (local drift,
half-applied state) is a full no-op — the backfill does NOT overwrite
stored values.
"""
import logging
from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import create_engine, text

from alembic import command

BACKEND_DIR = Path(__file__).resolve().parents[1]

# Revision right BEFORE the #676 tariff_type column (the new migration's parent).
LEGACY_REVISION = "f2a4b6c8d0e2"
# The #676 tariff_type migration itself (child of LEGACY_REVISION).
TARIFF_REVISION = "e9f3a5c7b1d9"

from alembic.script import ScriptDirectory  # noqa: E402

HEAD_REVISION = ScriptDirectory(
    str(BACKEND_DIR / "alembic")
).get_current_head()

pytestmark = pytest.mark.pure_unit  # own tmp-file DB; the session DB is untouched


def _cfg(db_path: Path) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _seed_tariff(db_path: Path, tid: str, title: str, is_active: int) -> None:
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO tariffs (id, service_id, title, description, price,"
            " created_at, updated_at, is_active)"
            " VALUES (:id, 's1', :title, NULL, 1000,"
            " datetime('now'), datetime('now'), :is_active)"
        ), {"id": tid, "title": title, "is_active": is_active})
    engine.dispose()


def _seed_service(db_path: Path) -> None:
    # At LEGACY (f2a4b6c8d0e2) ``services.specialty`` is long gone — the
    # GH #599 dictionary flip made ``specialty_id`` the NOT NULL reference;
    # seed the linked dictionary row alongside.
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO specialties (id, title, created_at, updated_at)"
            " VALUES ('spec-1', 'Живопись', datetime('now'), datetime('now'))"
        ))
        conn.execute(text(
            "INSERT INTO services (id, title, description, image_url,"
            " specialty_id, min_age, max_age, duration, record_info,"
            " created_at, updated_at, is_active)"
            " VALUES ('s1', 't', 'd', '', 'spec-1', 5, NULL, 90, '',"
            " datetime('now'), datetime('now'), 1)"
        ))
    engine.dispose()


def _upgrade_to_head(db_path: Path) -> None:
    logging.getLogger("alembic").setLevel(logging.WARNING)
    cfg = _cfg(db_path)
    command.upgrade(cfg, LEGACY_REVISION)
    _seed_service(db_path)
    _seed_tariff(db_path, "t1", "Индивидуальный", is_active=1)
    _seed_tariff(db_path, "t2", "  индивидуальный  ", is_active=1)
    _seed_tariff(db_path, "t3", "ИНДИВИДУАЛЬНЫЙ", is_active=1)
    _seed_tariff(db_path, "t4", "Индивидуальный тур", is_active=1)  # prefix — NOT a match
    _seed_tariff(db_path, "t5", "Взрослый", is_active=1)
    _seed_tariff(db_path, "t6", "Единый", is_active=1)
    # Soft-deleted rows are covered by the backfill too.
    _seed_tariff(db_path, "t7", "индивидуальный", is_active=0)
    command.upgrade(cfg, "head")


def test_tariff_type_backfill_by_title(tmp_path: Path) -> None:
    """upgrade → head: tariff_type derived from title (exact match only)."""
    db_path = tmp_path / "tariff_type_migration.db"
    _upgrade_to_head(db_path)

    engine = create_engine(f"sqlite:///{db_path}")
    with engine.connect() as conn:
        # At head.
        rows = lambda sql: [tuple(r) for r in conn.execute(text(sql))]  # noqa: E731
        assert rows("SELECT version_num FROM alembic_version") == [(HEAD_REVISION,)]

        expected = [
            ("t1", "Индивидуальный", 1, "individual"),
            ("t2", "  индивидуальный  ", 1, "individual"),  # trimmed + CI
            ("t3", "ИНДИВИДУАЛЬНЫЙ", 1, "individual"),  # case-insensitive
            ("t4", "Индивидуальный тур", 1, "group"),  # prefix — NOT a match
            ("t5", "Взрослый", 1, "group"),
            ("t6", "Единый", 1, "group"),
            ("t7", "индивидуальный", 0, "individual"),  # soft-deleted backfilled
        ]
        assert rows(
            "SELECT id, title, is_active, tariff_type FROM tariffs ORDER BY id"
        ) == expected

        # Column shape: NOT NULL with server_default 'group'.
        cols = {r[1]: r for r in conn.execute(text("PRAGMA table_info(tariffs)"))}
        assert cols["tariff_type"][3] == 1, "tariff_type must be NOT NULL"
        assert cols["tariff_type"][4] == "'group'", "server_default must be 'group'"
    engine.dispose()


def test_tariff_type_downgrade_drops_column(tmp_path: Path) -> None:
    """downgrade from head back to LEGACY_REVISION drops the column."""
    db_path = tmp_path / "tariff_type_downgrade.db"
    _upgrade_to_head(db_path)

    logging.getLogger("alembic").setLevel(logging.WARNING)
    cfg = _cfg(db_path)
    command.downgrade(cfg, LEGACY_REVISION)

    engine = create_engine(f"sqlite:///{db_path}")
    with engine.connect() as conn:
        cols = {r[1] for r in conn.execute(text("PRAGMA table_info(tariffs)"))}
        assert "tariff_type" not in cols
        # Titles untouched by both directions (nothing is deleted).
        titles = [r[0] for r in conn.execute(
            text("SELECT title FROM tariffs ORDER BY id")
        )]
        assert "Индивидуальный" in titles and "Единый" in titles
    engine.dispose()


def test_re_run_is_no_op_when_column_exists(tmp_path: Path) -> None:
    """Re-running the migration against a DB that already has the column
    (stamp behind + upgrade) is a no-op: the guard skips BOTH the add and
    the backfill — stored values (here: a drift on t1, the shape of an
    admin's manual pick) are NOT overwritten."""
    db_path = tmp_path / "tariff_type_rerun.db"
    _upgrade_to_head(db_path)

    # Simulate stored drift: the individual row now says group.
    engine = create_engine(f"sqlite:///{db_path}")
    with engine.begin() as conn:
        conn.execute(text("UPDATE tariffs SET tariff_type = 'group' WHERE id = 't1'"))
    engine.dispose()

    logging.getLogger("alembic").setLevel(logging.WARNING)
    cfg = _cfg(db_path)
    command.stamp(cfg, LEGACY_REVISION)
    # Re-run ONLY the tariff_type migration (its parent is LEGACY_REVISION):
    # upgrading to head would also re-run every NEWER migration in the chain
    # (e.g. the GH #708 locations index), which is out of this test's scope.
    command.upgrade(cfg, TARIFF_REVISION)

    engine = create_engine(f"sqlite:///{db_path}")
    with engine.connect() as conn:
        rows = lambda sql: [tuple(r) for r in conn.execute(text(sql))]  # noqa: E731
        assert rows("SELECT version_num FROM alembic_version") == [(TARIFF_REVISION,)]
        # Drift preserved (guard skipped the backfill), the rest untouched.
        assert rows(
            "SELECT id, tariff_type FROM tariffs ORDER BY id"
        ) == [
            ("t1", "group"),  # drift kept — NOT re-derived
            ("t2", "individual"),
            ("t3", "individual"),
            ("t4", "group"),
            ("t5", "group"),
            ("t6", "group"),
            ("t7", "individual"),
        ]
    engine.dispose()
