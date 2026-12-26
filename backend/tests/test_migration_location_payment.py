"""Migration test: locations gains a ``payment`` column (GH #854).

At ``c6e2a0b8d4f8`` (the notification stop-crane revision, the pre-payment
head) the ``locations`` table has no ``payment`` column. The #854 migration
``d6f8a0c2e4b6`` on top of it:

* adds ``payment`` as a nullable Text column with NO server default —
  existing rows (and the seed data) keep NULL;
* round-trips: the downgrade to ``c6e2a0b8d4f8`` drops the column.

The column is payment-terms text consumed by notification-template
variable substitution; it is never shown on the public site. Pattern:
``tests/test_migration_location_short_title.py``.
"""

from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.config import Config
from sqlalchemy import create_engine, text

import src.models  # noqa: F401 — registers all models (the connect listener chain)
from alembic import command

BACKEND_DIR = Path(__file__).resolve().parents[1]

# The revision the payment migration sits on (current head before #854).
PRE_PAYMENT_REVISION = "c6e2a0b8d4f8"
# The #854 payment migration itself (head after it).
PAYMENT_REVISION = "d6f8a0c2e4b6"
# The expression-based unique index on locations (created by c1d2e3f4a5b6,
# i.e. BELOW the payment migration in the chain — both of its directions
# must keep it alive).
SHORT_TITLE_INDEX = "ux_locations_lower_short_title"

pytestmark = pytest.mark.pure_unit  # own tmp-file DB; the session DB is untouched


def _alembic_config(db_url: str) -> Config:
    """Alembic config bound to a temp DB (same overrides as src/db/migrate.py)."""
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", db_url)
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _columns(url: str) -> dict[str, dict]:
    """Table columns of ``locations`` keyed by name (name, type, nullable…)."""
    engine = create_engine(url)
    try:
        with engine.connect() as conn:
            cols = sa.inspect(conn).get_columns("locations")
            return {c["name"]: c for c in cols}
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


def _locations_index_sql(url: str) -> dict[str, str]:
    """Raw CREATE INDEX statements of ``locations`` from sqlite_master.

    ``sa.inspect().get_indexes()`` silently SKIPS expression-based indexes
    (the exact mechanism that lost the index in the first place), so the
    assertion goes straight to the DDL — that also pins the definition:
    unique, on ``lower(trim(short_title))``, partial via ``sqlite_where``.
    """
    engine = create_engine(url)
    try:
        with engine.connect() as conn:
            rows = conn.execute(text(
                "SELECT name, sql FROM sqlite_master "
                "WHERE type = 'index' AND tbl_name = 'locations'"
            )).fetchall()
            return {name: sql for name, sql in rows}
    finally:
        engine.dispose()


class TestUpgrade:
    def test_upgrade_adds_nullable_payment_column(self, tmp_path: Path) -> None:
        """The upgrade creates the ``payment`` column — nullable Text, no
        server default — and pre-existing rows survive reading it as NULL."""
        db_file = tmp_path / "payment.db"
        url = f"sqlite:///{db_file}"
        cfg = _alembic_config(url)

        command.upgrade(cfg, PRE_PAYMENT_REVISION)
        assert "payment" not in _columns(url), (
            "payment must not exist before the #854 migration"
        )

        command.upgrade(cfg, PAYMENT_REVISION)

        col = _columns(url).get("payment")
        assert col is not None, "payment column missing after upgrade"
        assert col["nullable"] is True, f"payment must be nullable: {col}"
        assert isinstance(col["type"], sa.Text), (
            f"payment must be Text: {col['type']}"
        )
        assert _alembic_version(url) == PAYMENT_REVISION

        engine = create_engine(url)
        try:
            with engine.connect() as conn:
                values = conn.execute(
                    text("SELECT payment FROM locations")
                ).fetchall()
                assert all(row[0] is None for row in values), (
                    f"existing rows must read payment as NULL: {values}"
                )
        finally:
            engine.dispose()


class TestDowngrade:
    def test_downgrade_drops_the_column(self, tmp_path: Path) -> None:
        db_file = tmp_path / "downgrade.db"
        url = f"sqlite:///{db_file}"
        cfg = _alembic_config(url)

        command.upgrade(cfg, PAYMENT_REVISION)
        assert "payment" in _columns(url)

        command.downgrade(cfg, PRE_PAYMENT_REVISION)
        assert "payment" not in _columns(url), (
            "downgrade must drop the payment column"
        )
        assert _alembic_version(url) == PRE_PAYMENT_REVISION


class TestRoundtripKeepsExpressionIndex:
    def test_up_down_up_keeps_ux_locations_lower_short_title(
        self, tmp_path: Path
    ) -> None:
        """up → down → up keeps the expression index alive in every state.

        The downgrade rebuilds ``locations`` via batch_alter_table; alembic's
        batch recreate does not carry expression-based indexes over (the
        "Skipped unsupported reflection of expression-based index" warning),
        which used to lose ``ux_locations_lower_short_title`` and break the
        later ``DROP INDEX`` in c1d2e3f4a5b6's downgrade. The index must
        exist — with its exact definition — at PRE_PAYMENT_REVISION, at the
        payment head, and back again.
        """
        db_file = tmp_path / "roundtrip.db"
        url = f"sqlite:///{db_file}"
        cfg = _alembic_config(url)

        def _assert_index(context: str) -> None:
            ddl = _locations_index_sql(url).get(SHORT_TITLE_INDEX)
            assert ddl is not None, (
                f"{context}: {SHORT_TITLE_INDEX} is missing"
            )
            assert "UNIQUE" in ddl.upper(), f"{context}: not unique: {ddl}"
            assert "lower(trim(short_title))" in ddl, (
                f"{context}: expression changed: {ddl}"
            )
            assert "short_title IS NOT NULL" in ddl, (
                f"{context}: partial condition lost: {ddl}"
            )

        command.upgrade(cfg, PAYMENT_REVISION)
        _assert_index("after upgrade")

        command.downgrade(cfg, PRE_PAYMENT_REVISION)
        _assert_index("after downgrade")

        command.upgrade(cfg, PAYMENT_REVISION)
        _assert_index("after re-upgrade")
