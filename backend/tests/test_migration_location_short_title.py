"""Migration test: location.short_title becomes the site link key (GH #708).

At ``e9f3a5c7b1d9`` (the tariff-type revision, the pre-link head) the
``locations.short_title`` column is a free-form nullable string with no
uniqueness. The link-key migration ``c1d2e3f4a5b6`` on top of it:

* normalizes the legacy «empty» values (the admin form used to save an
  unfilled key as ``''`` or spaces) to NULL;
* creates the partial unique index on ``lower(trim(short_title))`` —
  case- and edge-space-insensitive across the whole table, archived rows
  included; «not set» (NULL) never collides;
* fails loudly when pre-existing rows already violate the key — the
  upgrade does NOT silently pass over duplicates (the owner checks
  production with read-only queries BEFORE deploying);
* round-trips: the downgrade to ``e9f3a5c7b1d9`` drops the index.

The index is handwritten in the migration (autogenerate skips expression
indexes); ``lower`` is the deterministic SQLite UDF the process-global
connect listener registers (``src/db/database.py``) — the specialty index
keys on the same one. Pattern: ``tests/test_user_client_migration.py``.
"""

import uuid
from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError

import src.models  # noqa: F401 — registers all models (the connect listener chain)
from alembic import command

BACKEND_DIR = Path(__file__).resolve().parents[1]

# The revision the link-key migration sits on (current head before #708).
PRE_LINK_REVISION = "e9f3a5c7b1d9"
# The #708 link-key migration itself (head after it).
LINK_REVISION = "c1d2e3f4a5b6"
INDEX_NAME = "ux_locations_lower_short_title"

pytestmark = pytest.mark.pure_unit  # own tmp-file DB; the session DB is untouched


def _alembic_config(db_url: str) -> Config:
    """Alembic config bound to a temp DB (same overrides as src/db/migrate.py)."""
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", db_url)
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _insert_location(url: str, short_title: str | None) -> None:
    """Raw row insert — legacy data shape, no ORM/service rules involved."""
    engine = create_engine(url)
    try:
        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO locations (id, title, short_title, capacity,"
                    " sort_order, is_active, is_public, created_at, updated_at)"
                    " VALUES (:id, :title, :short_title, 10, 0, 1, 1,"
                    " '2026-01-01 00:00:00', '2026-01-01 00:00:00')"
                ),
                {
                    "id": str(uuid.uuid4()),
                    "title": f"Studio {uuid.uuid4().hex[:6]}",
                    "short_title": short_title,
                },
            )
    finally:
        engine.dispose()


def _short_titles(url: str) -> list[str | None]:
    engine = create_engine(url)
    try:
        with engine.connect() as conn:
            return [
                r[0]
                for r in conn.execute(text("SELECT short_title FROM locations"))
            ]
    finally:
        engine.dispose()


def _index_row(url: str, index_name: str) -> tuple | None:
    """PRAGMA index_list row for ``index_name`` (seq, name, unique, origin, partial)."""
    engine = create_engine(url)
    try:
        with engine.connect() as conn:
            rows = conn.execute(
                text("PRAGMA index_list(locations)")
            ).fetchall()
            return next((r for r in rows if r[1] == index_name), None)
    finally:
        engine.dispose()


def _alembic_version(url: str) -> str:
    engine = create_engine(url)
    try:
        with engine.connect() as conn:
            return conn.execute(
                text("SELECT version_num FROM alembic_version")
            ).scalar_one()
    finally:
        engine.dispose()


class TestUpgradeNormalizesAndCreatesIndex:
    def test_empty_and_whitespace_become_null_and_index_exists(
        self, tmp_path: Path
    ) -> None:
        """Legacy «empty» keys ('' and spaces) normalize to NULL; a set key
        survives; the partial unique index exists after the upgrade."""
        db_file = tmp_path / "normalize.db"
        url = f"sqlite:///{db_file}"
        cfg = _alembic_config(url)

        command.upgrade(cfg, PRE_LINK_REVISION)
        _insert_location(url, "")
        _insert_location(url, "   ")
        _insert_location(url, None)
        _insert_location(url, "grand")

        command.upgrade(cfg, LINK_REVISION)

        titles = _short_titles(url)
        assert titles.count(None) == 3, (
            f"empty/whitespace/NULL keys must all be NULL after the upgrade: {titles}"
        )
        assert titles.count("grand") == 1, f"a set key must survive: {titles}"

        row = _index_row(url, INDEX_NAME)
        assert row is not None, f"{INDEX_NAME} missing after upgrade"
        assert row[2] == 1, f"{INDEX_NAME} must be UNIQUE: {row}"


class TestUniquenessAtHead:
    def test_second_grand_row_rejected(self, tmp_path: Path) -> None:
        """The key is unique case- and edge-space-insensitively; a distinct
        key is accepted (the rejection comes from the index, not the table)."""
        db_file = tmp_path / "unique.db"
        url = f"sqlite:///{db_file}"
        cfg = _alembic_config(url)

        command.upgrade(cfg, LINK_REVISION)
        _insert_location(url, "grand")

        with pytest.raises(IntegrityError):
            _insert_location(url, "GRAND")

        with pytest.raises(IntegrityError):
            _insert_location(url, "  grand  ")

        _insert_location(url, "alpika")  # a different key — fine


class TestUpgradeFailsOnDuplicates:
    def test_upgrade_refuses_to_silently_pass(self, tmp_path: Path) -> None:
        """Pre-existing ``grand`` + ``GRAND`` rows (legal at the pre-link
        revision) make the upgrade fail with IntegrityError — and the
        version stamp stays on the pre-link revision (no silent pass)."""
        db_file = tmp_path / "duplicates.db"
        url = f"sqlite:///{db_file}"
        cfg = _alembic_config(url)

        command.upgrade(cfg, PRE_LINK_REVISION)
        _insert_location(url, "grand")
        _insert_location(url, "GRAND")

        with pytest.raises(IntegrityError):
            command.upgrade(cfg, LINK_REVISION)

        assert _alembic_version(url) == PRE_LINK_REVISION


class TestDowngrade:
    def test_downgrade_drops_the_index(self, tmp_path: Path) -> None:
        db_file = tmp_path / "downgrade.db"
        url = f"sqlite:///{db_file}"
        cfg = _alembic_config(url)

        command.upgrade(cfg, LINK_REVISION)
        assert _index_row(url, INDEX_NAME) is not None

        command.downgrade(cfg, PRE_LINK_REVISION)
        assert _index_row(url, INDEX_NAME) is None, (
            f"downgrade must drop {INDEX_NAME}"
        )
