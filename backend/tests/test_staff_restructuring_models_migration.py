"""Staff restructuring #266 Task 1 — ORM models + migration + seed.

Verifies the new schema shape (staff / masters / positions / staff_positions),
that the per-test alembic circuit raises it without FK errors, and that the
seed populates the new tables with unchanged ids (m1–m5, m7).

The users-link history is asserted PER REVISION (#611 split pattern): the
#266 shape (``users.staff_id``) at the revision where it was true, the
#611 shape (column gone, ``staff.user_id`` owns the link) at head.
"""

import logging
from pathlib import Path

from alembic.config import Config
from sqlalchemy import create_engine, text

from alembic import command
from src.db.base import Base
from src.models import Master, Position, Staff, User, UserSettings
from tests.conftest import query_db

BACKEND_DIR = Path(__file__).resolve().parents[1]

# The #266 revision where ``users.staff_id`` was born (renamed master_id).
STAFF_RESTRUCTURING_REVISION = "e5f7a9c3b1d8"


def _alembic_config(db_path: Path) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def _upgrade(db_path: Path, revision: str) -> None:
    logging.getLogger("alembic").setLevel(logging.WARNING)
    command.upgrade(_alembic_config(db_path), revision)


def _table_cols(db_path: Path, table: str) -> set[str]:
    engine = create_engine(f"sqlite:///{db_path}")
    try:
        with engine.connect() as conn:
            return {
                r[1] for r in conn.execute(text(f"PRAGMA table_info({table})"))
            }
    finally:
        engine.dispose()


def _table_fks(db_path: Path, table: str) -> list[dict]:
    engine = create_engine(f"sqlite:///{db_path}")
    try:
        with engine.connect() as conn:
            return [
                {"from": r[3], "table": r[2], "to": r[4]}
                for r in conn.execute(text(f"PRAGMA foreign_key_list({table})"))
            ]
    finally:
        engine.dispose()


def _unique_covered(db_path: Path, table: str) -> set[str]:
    """Columns covered by at least one UNIQUE index (constraint autoindexes
    included — read via PRAGMA, the dialect API hides them)."""
    engine = create_engine(f"sqlite:///{db_path}")
    try:
        with engine.connect() as conn:
            covered: set[str] = set()
            for r in conn.execute(text(f"PRAGMA index_list({table})")):
                if r[2]:  # the unique flag
                    for ir in conn.execute(text(f"PRAGMA index_info({r[1]})")):
                        covered.add(ir[2])
            return covered
    finally:
        engine.dispose()


def _cols(table: str) -> set[str]:
    """Column names of *table* per PRAGMA (works against the test DB file)."""
    return {r["name"] for r in query_db(f"PRAGMA table_info({table})")}


def _pk(table: str) -> list[str]:
    """PK column names of *table*, in declaration order."""
    rows = sorted(
        (r for r in query_db(f"PRAGMA table_info({table})") if r["pk"]),
        key=lambda r: r["pk"],
    )
    return [r["name"] for r in rows]


def _fks(table: str) -> list[dict]:
    """FK list of *table* (referred table/columns, ondelete)."""
    out: list[dict] = []
    for r in query_db(f"PRAGMA foreign_key_list({table})"):
        out.append(
            {
                "table": r["table"],
                "from": r["from"],
                "to": r["to"],
                "on_delete": r["on_delete"],
            }
        )
    return out


class TestStaffTableShape:
    """staff = renamed masters: people columns only (spec «Модель данных»)."""

    def test_staff_columns(self) -> None:
        cols = _cols("staff")
        expected = {
            "id", "first_name", "last_name", "avatar_url", "sort_order",
            "is_active", "created_at", "updated_at",
        }
        assert expected <= cols
        # specialty/color/position left the table (moved to masters/positions)
        assert not ({"specialty", "color", "position"} & cols)

    def test_masters_is_extension_table(self) -> None:
        """masters: PK staff_id → staff.id CASCADE + color/is_active
        (GH #599 R3: the free-text specialty column is dropped — the
        directions live in the staff_specialties M2M)."""
        cols = _cols("masters")
        assert cols == {
            "staff_id", "color", "is_active",
            "created_at", "updated_at",
        }

    def test_masters_pk_is_staff_id(self) -> None:
        assert _pk("masters") == ["staff_id"]

    def test_masters_fk_cascades_on_staff_delete(self) -> None:
        fks = _fks("masters")
        assert len(fks) == 1
        assert fks[0]["table"] == "staff"
        assert fks[0]["from"] == "staff_id"
        assert fks[0]["to"] == "id"
        assert fks[0]["on_delete"].upper() == "CASCADE"

    def test_positions_table(self) -> None:
        cols = _cols("positions")
        assert {"id", "title", "is_system", "created_at", "updated_at"} <= cols

    def test_staff_positions_join(self) -> None:
        cols = _cols("staff_positions")
        assert cols == {"staff_id", "position_id"}


class TestUsersRetargeted:
    """users.master_id → users.staff_id (D9) — born at the #266 revision,
    REMOVED by #611: the identity link lives on the cards (``staff.user_id``).
    Historical shape asserted at its own revision; the #611 shape at head
    (the test_user_client_migration.py split pattern)."""

    def test_users_column_renamed(self, tmp_path: Path) -> None:
        db_path = tmp_path / "users_renamed.db"
        _upgrade(db_path, STAFF_RESTRUCTURING_REVISION)
        cols = _table_cols(db_path, "users")
        assert "staff_id" in cols
        assert "master_id" not in cols

        # #611 at head: the column is gone, the card-side link took over.
        _upgrade(db_path, "head")
        cols = _table_cols(db_path, "users")
        assert "staff_id" not in cols
        assert "master_id" not in cols
        assert "user_id" in _table_cols(db_path, "staff")

    def test_users_fk_points_to_staff(self, tmp_path: Path) -> None:
        db_path = tmp_path / "users_fk.db"
        _upgrade(db_path, STAFF_RESTRUCTURING_REVISION)
        fks = [fk for fk in _table_fks(db_path, "users") if fk["from"] == "staff_id"]
        assert len(fks) == 1
        assert fks[0]["table"] == "staff"

        # #611 at head: the FK inverted — staff.user_id → users.id.
        _upgrade(db_path, "head")
        fks = [fk for fk in _table_fks(db_path, "staff") if fk["from"] == "user_id"]
        assert len(fks) == 1
        assert fks[0]["table"] == "users"
        assert not [
            fk for fk in _table_fks(db_path, "users") if fk["from"] == "staff_id"
        ]

    def test_users_staff_id_unique(self, tmp_path: Path) -> None:
        db_path = tmp_path / "users_unique.db"
        _upgrade(db_path, STAFF_RESTRUCTURING_REVISION)
        assert "staff_id" in _unique_covered(db_path, "users"), (
            "users.staff_id must carry a unique constraint (at the #266 revision)"
        )

        # #611 at head: uniqueness moved to the card side.
        _upgrade(db_path, "head")
        assert "staff_id" not in _unique_covered(db_path, "users")
        assert "user_id" in _unique_covered(db_path, "staff"), (
            "staff.user_id must carry the one-account-per-card unique constraint"
        )


class TestFKRetargeting:
    """activities/master_tags keep master_id, FK → new masters.staff_id (D9)."""

    def test_activities_fk(self) -> None:
        fks = [fk for fk in _fks("activities") if fk["from"] == "master_id"]
        assert len(fks) == 1
        assert fks[0]["table"] == "masters"
        assert fks[0]["to"] == "staff_id"

    def test_master_tags_fk(self) -> None:
        fks = [fk for fk in _fks("master_tags") if fk["from"] == "master_id"]
        assert len(fks) == 1
        assert fks[0]["table"] == "masters"
        assert fks[0]["to"] == "staff_id"

    def test_user_settings_column_renamed(self) -> None:
        cols = _cols("user_settings")
        assert "column_order_staff" in cols
        assert "column_order_masters" not in cols


class TestOrmModels:
    """Python-side: classes exist, register in metadata, right tablenames."""

    def test_staff_model(self) -> None:
        assert Staff.__tablename__ == "staff"
        assert "staff" in Base.metadata.tables

    def test_master_model_is_extension(self) -> None:
        assert Master.__tablename__ == "masters"
        cols = {c.name for c in Master.__table__.columns}
        # GH #599 R3: the free-text ``specialty`` column is dropped —
        # the directions live in the ``staff_specialties`` M2M.
        assert cols == {"staff_id", "color", "is_active",
                        "created_at", "updated_at"}
        assert "staff_specialties" in Base.metadata.tables

    def test_position_model_and_join(self) -> None:
        assert Position.__tablename__ == "positions"
        assert "staff_positions" in Base.metadata.tables

    def test_user_model_staff_id(self) -> None:
        """#611 inverted the ORM shape: ``users.staff_id`` is GONE — the
        link attribute lives on the Staff card (``staff.user_id``)."""
        assert not hasattr(User, "staff_id")
        assert not hasattr(User, "master_id")
        assert hasattr(Staff, "user_id")

    def test_user_settings_model(self) -> None:
        assert hasattr(UserSettings, "column_order_staff")
        assert not hasattr(UserSettings, "column_order_masters")

    def test_dead_enums_removed(self) -> None:
        """Position/Specialty str-enums are dead after the dict tables."""
        import src.models.enums as enums

        assert not hasattr(enums, "Position")
        assert not hasattr(enums, "Specialty")


class TestSeed:
    """Seed writes staff/masters/positions rows with unchanged ids."""

    def test_seed_populates_new_tables(self) -> None:
        import asyncio

        from src.db.database import DBManager
        from src.seed.seed import seed_data

        async def _run() -> None:
            manager = DBManager("sqlite+aiosqlite:///:memory:")
            try:
                await seed_data(manager)
                async with manager.async_session() as session:
                    # Seed ids are UUIDs (GH #491) — cards resolve by sort_order.
                    staff_rows = (await session.execute(text(
                        "SELECT id, sort_order FROM staff ORDER BY sort_order"
                    ))).all()
                    assert [r[1] for r in staff_rows] == [0, 1, 2, 3, 4, 5]
                    staff_ids = [r[0] for r in staff_rows]

                    masters = (await session.execute(text(
                        "SELECT staff_id, color, is_active FROM masters"
                    ))).all()
                    by_staff = {m[0]: m[1:] for m in masters}
                    assert sorted(by_staff.keys()) == sorted(staff_ids)
                    # The first card's extension row (former alias m1);
                    # GH #599: its direction is a staff_specialties LINK.
                    assert by_staff[staff_ids[0]] == ("#5B8C7A", 1)
                    m1_specs = (await session.execute(text(
                        "SELECT s.title FROM staff_specialties ss"
                        " JOIN specialties s ON s.id = ss.specialty_id"
                        " WHERE ss.staff_id = :sid ORDER BY s.title"
                    ), {"sid": staff_ids[0]})).scalars().all()
                    assert m1_specs == ["Живопись"]

                    positions = dict((await session.execute(text(
                        "SELECT id, title FROM positions"
                    ))).all())
                    assert positions["master"] == "Мастер"
                    assert positions["admin"] == "Администратор"
                    assert "smm" in positions  # user-defined, unassigned

                    links = (await session.execute(text(
                        "SELECT sp.staff_id, sp.position_id FROM staff_positions sp"
                    ))).all()
                    assert set(links) == {(sid, "master") for sid in staff_ids}

                    # users: the demo master account links to the first card
                    # via the CARD-side link (#611: staff.user_id).
                    users = (await session.execute(text(
                        "SELECT id, phone FROM users ORDER BY phone"
                    ))).all()
                    assert [u[1] for u in users] == [
                        "+79990000001", "+79990000002",
                    ]
                    master_uid = users[1][0]
                    first_card_uid = (await session.execute(text(
                        "SELECT user_id FROM staff ORDER BY sort_order LIMIT 1"
                    ))).scalar_one()
                    assert first_card_uid == master_uid
            finally:
                await manager.engine.dispose()

        asyncio.run(_run())
