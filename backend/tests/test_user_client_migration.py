"""Migration test: the client-card identity link across its two eras.

The #499 link lived on the user (``users.client_id``); #611 moved it onto
the card (``clients.user_id``) and removed the user column. Each shape is
asserted at the revision where it is true (the split-revision pattern of
``tests/domain_events/test_persona_migration.py``):

* at ``f8d2a4c6b9e1`` (the #499 link revision): ``users.client_id`` exists
  (nullable String(36)), FK → ``clients.id``, a unique index covers it —
  the ``staff_id`` mirror (GH #266), one account per client card;
* at head: ``users.client_id`` is GONE and ``clients.user_id`` carries the
  link (nullable, FK → ``users.id``, unique);
* round-trips: the historical #499 pair (``f8d2a4c6b9e1`` ↔ its parent)
  rebuilds the old column; the #611 chain (head ↔ ``624dc96d91a1``) moves
  the link to the card and back;
* ORM parity: ``Base.metadata`` matches the migrated schema column-for-
  column at head — the no-drift contract, model side.
"""

from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.config import Config
from sqlalchemy import create_engine, text

import src.models  # noqa: F401 — registers all models
from alembic import command
from src.db.base import Base

BACKEND_DIR = Path(__file__).resolve().parents[1]

# The #499 revision that created ``users.client_id`` (parent: c970adc6b3d6).
CLIENT_LINK_REVISION = "f8d2a4c6b9e1"
# The revision right BELOW the #611 persona chain — the last one that still
# carries the old ``users.client_id`` shape.
PRE_PERSONA_REVISION = "624dc96d91a1"

pytestmark = pytest.mark.pure_unit  # own tmp-file DB; the session DB is untouched


def _alembic_config(db_url: str) -> Config:
    """Alembic config bound to a temp DB (same overrides as src/db/migrate.py)."""
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", db_url)
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


@pytest.fixture(scope="module")
def at_link_revision_url(tmp_path_factory) -> str:
    """Clean DB at the #499 link revision; historical checks share it."""
    db_file = tmp_path_factory.mktemp("user_client_migration") / "at_link.db"
    url = f"sqlite:///{db_file}"
    command.upgrade(_alembic_config(url), CLIENT_LINK_REVISION)
    return url


@pytest.fixture(scope="module")
def at_head_url(tmp_path_factory) -> str:
    """Clean DB at head; #611-shape checks share it."""
    db_file = tmp_path_factory.mktemp("user_client_migration") / "at_head.db"
    url = f"sqlite:///{db_file}"
    command.upgrade(_alembic_config(url), "head")
    return url


def _columns(url: str, table: str) -> dict[str, dict]:
    engine = create_engine(url)
    try:
        inspector = sa.inspect(engine)
        assert table in inspector.get_table_names()
        return {c["name"]: c for c in inspector.get_columns(table)}
    finally:
        engine.dispose()


def _foreign_keys(url: str, table: str) -> list[dict]:
    engine = create_engine(url)
    try:
        return sa.inspect(engine).get_foreign_keys(table)
    finally:
        engine.dispose()


def _unique_index_columns(url: str, table: str) -> set[str]:
    """Columns covered by at least one unique index — via PRAGMA, not the
    inspector: SQLAlchemy's ``get_indexes()`` hides SQLite's internal
    ``sqlite_autoindex_*`` indexes that back inline UNIQUE constraints
    (e.g. ``uq_users_client_id``), so the dialect API would miss them.
    Filter is the UNIQUE flag, not the origin: the #499 link was an inline
    constraint (origin 'u'), the #611 card link is a named unique INDEX
    (origin 'c') — both must count."""
    engine = create_engine(url)
    try:
        with engine.connect() as conn:
            unique_idx = [
                r[1] for r in conn.execute(
                    text(f"PRAGMA index_list({table})")
                ).fetchall()
                if r[2]  # the UNIQUE flag
            ]
            covered: set[str] = set()
            for idx in unique_idx:
                rows = conn.execute(
                    text(f"PRAGMA index_info({idx})")
                ).fetchall()
                covered.update(r[2] for r in rows)
            return covered
    finally:
        engine.dispose()


class TestAtClientLinkRevision:
    """The historical #499 shape — true at ``f8d2a4c6b9e1``, superseded at
    head by the card-side link (asserted in :class:`TestAtHead`)."""

    def test_client_id_column_shape(self, at_link_revision_url: str) -> None:
        users = _columns(at_link_revision_url, "users")
        assert "client_id" in users, "users.client_id not created at the #499 revision"
        col = users["client_id"]
        assert col["nullable"] is True, "client_id must be nullable (optional link)"
        assert col["type"].length == 36  # uuid-string PK width, staff_id mirror

    def test_client_id_fk_to_clients(self, at_link_revision_url: str) -> None:
        fks = _foreign_keys(at_link_revision_url, "users")
        assert any(
            fk["constrained_columns"] == ["client_id"]
            and fk["referred_table"] == "clients"
            and fk["referred_columns"] == ["id"]
            for fk in fks
        ), f"FK users.client_id → clients.id missing: {fks}"

    def test_client_id_unique(self, at_link_revision_url: str) -> None:
        covered = _unique_index_columns(at_link_revision_url, "users")
        assert "client_id" in covered, f"no unique index on users.client_id: {covered}"


class TestAtHead:
    """The #611 shape: the user-side column is gone; the card owns the link."""

    def test_user_client_id_removed_at_head(self, at_head_url: str) -> None:
        assert "client_id" not in _columns(at_head_url, "users"), (
            "users.client_id must be dropped by the #611 contract step"
        )
        assert "client_id" not in _unique_index_columns(at_head_url, "users")

    def test_client_user_id_column_shape(self, at_head_url: str) -> None:
        clients = _columns(at_head_url, "clients")
        assert "user_id" in clients, "clients.user_id not created by upgrade head"
        col = clients["user_id"]
        assert col["nullable"] is True, "user_id must be nullable (optional link)"

    def test_client_user_id_fk_to_users(self, at_head_url: str) -> None:
        fks = _foreign_keys(at_head_url, "clients")
        assert any(
            fk["constrained_columns"] == ["user_id"]
            and fk["referred_table"] == "users"
            and fk["referred_columns"] == ["id"]
            for fk in fks
        ), f"FK clients.user_id → users.id missing: {fks}"

    def test_client_user_id_unique(self, at_head_url: str) -> None:
        covered = _unique_index_columns(at_head_url, "clients")
        assert "user_id" in covered, f"no unique index on clients.user_id: {covered}"


class TestRoundtrip:
    def test_downgrade_drops_link_then_upgrade_rebuilds(
        self, tmp_path: Path,
    ) -> None:
        """The historical #499 round-trip, pinned at its own revision pair."""
        db_file = tmp_path / "roundtrip_legacy.db"
        url = f"sqlite:///{db_file}"
        cfg = _alembic_config(url)

        command.upgrade(cfg, CLIENT_LINK_REVISION)
        assert "client_id" in _columns(url, "users")
        assert "client_id" in _unique_index_columns(url, "users")

        command.downgrade(cfg, "c970adc6b3d6")
        assert "client_id" not in _columns(url, "users")
        assert "client_id" not in _unique_index_columns(url, "users")
        assert all(
            fk["constrained_columns"] != ["client_id"]
            for fk in _foreign_keys(url, "users")
        )

        command.upgrade(cfg, CLIENT_LINK_REVISION)
        assert "client_id" in _columns(url, "users")

    def test_persona_roundtrip_moves_link_to_the_card_and_back(
        self, tmp_path: Path,
    ) -> None:
        """The #611 round-trip: head ↔ the pre-persona revision. Below the
        chain the OLD shape is back (users.client_id); at head the link
        lives on the card."""
        db_file = tmp_path / "roundtrip_persona.db"
        url = f"sqlite:///{db_file}"
        cfg = _alembic_config(url)

        command.upgrade(cfg, "head")
        assert "user_id" in _columns(url, "clients")
        assert "client_id" not in _columns(url, "users")

        command.downgrade(cfg, PRE_PERSONA_REVISION)
        assert "user_id" not in _columns(url, "clients")
        assert "client_id" in _columns(url, "users")
        assert "client_id" in _unique_index_columns(url, "users")

        command.upgrade(cfg, "head")
        assert "user_id" in _columns(url, "clients")
        assert "client_id" not in _columns(url, "users")


class TestOrmParity:
    def test_metadata_matches_migrated_schema(self, at_head_url: str) -> None:
        """Every Base.metadata table exists after upgrade head with exactly
        the declared column names — the model side of the no-drift contract.

        Exact both ways — since GH #599 Task 3 the Service ORM model maps
        ``specialty_id`` and R2 dropped the legacy ``specialty`` column,
        so no transition-window whitelist remains.
        """
        engine = create_engine(at_head_url)
        try:
            inspector = sa.inspect(engine)
            db_tables = set(inspector.get_table_names())
            for table in Base.metadata.sorted_tables:
                assert table.name in db_tables, (
                    f"ORM table {table.name!r} not created by migrations"
                )
                reflected = {c["name"] for c in inspector.get_columns(table.name)}
                declared = {c.name for c in table.columns}
                extra_db = reflected - declared
                extra_model = declared - reflected
                assert not extra_db and not extra_model, (
                    f"{table.name}: migration/model column drift —"
                    f" only-in-db={sorted(extra_db)},"
                    f" only-in-model={sorted(extra_model)}"
                )
        finally:
            engine.dispose()
