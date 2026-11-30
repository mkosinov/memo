"""#611 — the card-side identity link ``clients.user_id``.

Spec §3.1 (docs/specs/2026-11-19-shared-account-personas-611-design.md):
the client card owns the link to its login account — column ``user_id``
(FK → users, unique, nullable), mirroring the existing ``staff.user_id``
pattern (FK NO ACTION, one account per card). The former
``users.client_id`` forward column (#499) is REMOVED. The shared test DB
is built by the session-scoped ``db_engine`` fixture via ``alembic
upgrade head``, so PRAGMA introspection here asserts the MIGRATED schema
(model+migration together); the chain itself is covered by
``tests/test_user_client_migration.py``.
"""

from __future__ import annotations

import sqlite3
import uuid

import pytest

from tests.conftest import query_db, query_db_params

pytestmark = pytest.mark.api  # shared test DB (rebuilt from ORM metadata)


def _insert_client(phone: str) -> str:
    """Insert a clients row directly; returns its id."""
    client_id = str(uuid.uuid4())
    query_db_params(
        "INSERT INTO clients (id, phone, is_active, created_at, updated_at)"
        " VALUES (:id, :phone, 1, datetime('now'), datetime('now'))",
        {"id": client_id, "phone": phone},
    )
    return client_id


def _insert_user(phone: str) -> str:
    """Insert a bare users row (client persona: role NULL); returns its id."""
    user_id = str(uuid.uuid4())
    query_db_params(
        "INSERT INTO users (id, phone, password_hash, role,"
        " email_is_confirmed, phone_is_confirmed, is_active, created_at, updated_at)"
        " VALUES (:id, :phone, NULL, NULL, 0, 0, 1,"
        " datetime('now'), datetime('now'))",
        {"id": user_id, "phone": phone},
    )
    return user_id


def _link(client_id: str, user_id: str | None) -> None:
    """Set (or clear) the card's identity link."""
    query_db_params(
        "UPDATE clients SET user_id = :user_id WHERE id = :id",
        {"id": client_id, "user_id": user_id},
    )


class TestClientUserIdColumn:
    def test_column_shape_fk_and_unique(self) -> None:
        """clients.user_id: nullable, FK → users.id, unique — the
        staff.user_id mirror (one account per card). The spec pins
        nullable+unique+FK, not the declared SQL type: the shipped expand
        DDL (b5d62c8260ba) declares INTEGER affinity where the model says
        String(36) — a benign SQLite drift (TEXT values store fine, FK and
        unique indexes unaffected); UUID storage is proven by the
        round-trip test below."""
        cols = {r["name"]: r for r in query_db("PRAGMA table_info(clients)")}
        assert "user_id" in cols, "clients.user_id missing from the model"
        col = cols["user_id"]
        assert col["notnull"] == 0, "user_id must be nullable (link is optional)"

        fks = query_db("PRAGMA foreign_key_list(clients)")
        assert any(
            fk["from"] == "user_id" and fk["table"] == "users" and fk["to"] == "id"
            for fk in fks
        ), f"FK clients.user_id → users.id missing: {fks}"

        # Uniqueness: some unique index in sqlite_master covers exactly user_id.
        indexes = query_db("PRAGMA index_list(clients)")
        unique_indexes = [r["name"] for r in indexes if r["unique"]]
        covered = {
            col_row["name"]
            for idx in unique_indexes
            for col_row in query_db(f"PRAGMA index_info({idx})")
        }
        assert "user_id" in covered, (
            f"no unique index covers clients.user_id: indexes={indexes}"
        )

    def test_link_persists_and_is_unique_per_account(self) -> None:
        """The link round-trips and is 1:1 — a second card cannot point at
        the same account."""
        card = _insert_client("+79995550101")
        user_id = _insert_user("+79995550102")
        _link(card, user_id)

        row = query_db(f"SELECT user_id FROM clients WHERE id = '{card}'")
        assert row[0]["user_id"] == user_id

        other_card = _insert_client("+79995550103")
        with pytest.raises(sqlite3.IntegrityError):
            _link(other_card, user_id)

        # A NULL link stays free for any number of cards (anonymous
        # clients) — nullable, not NOT NULL.
        _link(other_card, None)
        _link(_insert_client("+79995550104"), None)
        _link(_insert_client("+79995550105"), None)
