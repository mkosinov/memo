"""Migration contract for art-point location and public service fields (#865)."""

from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import create_engine, text

from alembic import command

BACKEND_DIR = Path(__file__).resolve().parents[1]
PREVIOUS = "d6f8a0c2e4b6"
REVISION = "a6c8e0f2b4d6"
pytestmark = pytest.mark.pure_unit


def _config(db_file: Path) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_file}")
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def test_upgrade_defaults_existing_locations_and_downgrade_guard(tmp_path: Path) -> None:
    db_file = tmp_path / "art_points.db"
    cfg = _config(db_file)
    command.upgrade(cfg, PREVIOUS)
    engine = create_engine(f"sqlite:///{db_file}")
    with engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO locations (id, title, capacity, sort_order, is_public, is_active, created_at, updated_at) "
            "VALUES ('legacy-location', 'Legacy', 8, 0, 1, 1, datetime('now'), datetime('now'))"
        ))
    engine.dispose()

    command.upgrade(cfg, REVISION)
    engine = create_engine(f"sqlite:///{db_file}")
    with engine.begin() as conn:
        assert conn.execute(text("SELECT kind FROM locations WHERE id='legacy-location'")).scalar_one() == "studio"
        service_columns = {row[1]: row for row in conn.execute(text("PRAGMA table_info(services)"))}
        assert service_columns["use_online_title"][3] == 1
        assert service_columns["use_online_title"][4] == "0"
        conn.execute(text("UPDATE locations SET kind='art_point' WHERE id='legacy-location'"))
    engine.dispose()

    with pytest.raises(RuntimeError, match="Cannot downgrade #865"):
        command.downgrade(cfg, PREVIOUS)

    engine = create_engine(f"sqlite:///{db_file}")
    with engine.begin() as conn:
        conn.execute(text("UPDATE locations SET kind='studio' WHERE id='legacy-location'"))
    engine.dispose()
    command.downgrade(cfg, PREVIOUS)
