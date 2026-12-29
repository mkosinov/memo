"""Migration and direct database constraints for the certificate ledger."""

import sqlite3

import pytest

from alembic import command
from tests.test_migration_cashboxes import (
    PARENT_REVISION as PRE_CASHBOXES,
)
from tests.test_migration_cashboxes import (
    _cfg,
    _seed_legacy_payments,
)

pytestmark = pytest.mark.pure_unit  # Uses private files rather than the shared fixture.
PARENT = "b91ef44c6f02"
REVISION = "2a646eaa293e"

ISSUE = """
INSERT INTO certificates
(id, number, sale_id, nominal, balance, inscription, issued_at, expires_at)
VALUES ('c1', 'aBC123', 's1', 500, 500, '', '2026-01-01 00:00:00.000000', '2027-01-01 00:00:00.000000')
"""
CREDIT = """
INSERT INTO certificate_operations (certificate_id, kind, amount, balance_after, operation_at)
VALUES ('c1', 'issue', 500, 500, '2026-01-01')
"""
DEBIT = """
INSERT INTO certificate_operations
(certificate_id, kind, amount, balance_after, operation_at, request_id, channel, target_kind, target_id)
VALUES ('c1', 'debit', -100, 400, '2026-01-02', 'debit-1', 'online', 'sale', 's2')
"""


def test_upgrade_preserves_payments_and_cashboxes(tmp_path):
    path = tmp_path / "existing.db"
    config = _cfg(path)
    command.upgrade(config, PRE_CASHBOXES)
    _seed_legacy_payments(path)
    command.upgrade(config, PARENT)
    with sqlite3.connect(path) as db:
        queries = [
            "SELECT * FROM records ORDER BY id",
            "SELECT * FROM payments ORDER BY id",
            "SELECT * FROM cashboxes ORDER BY id",
            "SELECT * FROM cashbox_operations ORDER BY id",
            "SELECT sum(amount_kopecks) FROM cashbox_operations GROUP BY cashbox_id ORDER BY cashbox_id",
        ]
        before = [db.execute(query).fetchall() for query in queries]
        assert all(before)
        command.upgrade(config, REVISION)
        assert [db.execute(query).fetchall() for query in queries] == before
        assert db.execute("SELECT * FROM certificates").fetchall() == []
        assert db.execute("SELECT * FROM certificate_operations").fetchall() == []
        command.downgrade(config, PARENT)
        assert [db.execute(query).fetchall() for query in queries] == before
        assert not db.execute("SELECT name FROM sqlite_master WHERE name LIKE 'certificate%'").fetchall()


def test_migrated_certificate_constraints_and_downgrade_guard(tmp_path):
    path = tmp_path / "ledger.db"
    config = _cfg(path)
    command.upgrade(config, REVISION)
    with sqlite3.connect(path) as db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute(ISSUE)
        db.execute(ISSUE.replace("'c1'", "'c2'").replace("'s1'", "'s2'").replace("aBC123", "ABC123"))
        manual = ISSUE.replace("sale_id,", "manual_request_id,").replace(
            "'c1'", "'manual'",
        ).replace("aBC123", "MaNu01")
        db.execute(manual)
        db.execute(CREDIT)
        db.execute(DEBIT)
        db.execute("UPDATE certificates SET balance = 400 WHERE id = 'c1'")
        invalid = (
            manual.replace("'manual'", "'another'").replace("MaNu01", "MaNu02"),
            ISSUE.replace("'c1'", "'c3'").replace("'s1'", "'s3'").replace(
                "aBC123", "ABC999",
            ).replace("2027-01-01 00", "2027-01-01T00"),
            ISSUE.replace("'c1'", "'c3'").replace("'s1'", "'s3'"),
            ISSUE.replace("'c1'", "'c3'").replace("aBC123", "XYZ012"),
            ISSUE.replace("'c1'", "'c3'").replace("aBC123", "XYZ!12").replace("'s1'", "'s3'"),
            ISSUE.replace("'c1'", "'c3'").replace("aBC123", "XYZ012").replace("'s1'", "NULL"),
            ISSUE.replace("sale_id,", "sale_id, manual_request_id,").replace(
                "'s1',", "'s3', 'manual',",
            ).replace("'c1'", "'c3'").replace("aBC123", "XYZ012"),
            "UPDATE certificates SET balance = -1 WHERE id = 'c1'",
            "UPDATE certificates SET balance = 501 WHERE id = 'c1'",
            "UPDATE certificates SET balance = 12.5 WHERE id = 'c1'",
            CREDIT,
            CREDIT.replace("'c1'", "'c2'").replace("500", "499"),
            DEBIT,
            DEBIT.replace("INSERT INTO", "INSERT OR REPLACE INTO").replace("-100", "-99"),
            "UPDATE certificates SET expires_at = '2027-01-01T00:00:00' WHERE id = 'c1'",
            DEBIT.replace("'debit-1'", "'debit-2'").replace("-100", "100"),
            DEBIT.replace("'c1'", "'missing'"),
            DEBIT.replace("'debit-1'", "NULL"),
            "UPDATE certificate_operations SET balance_after = 1",
            "DELETE FROM certificate_operations",
            "DELETE FROM certificates WHERE id = 'c1'",
        )
        for statement in invalid:
            with pytest.raises(sqlite3.IntegrityError):
                db.execute(statement)
        for column, value in {
            "number": "'ZYX987'", "sale_id": "'s3'", "nominal": "600",
            "inscription": "'changed'", "expires_at": "'2028-01-01'",
        }.items():
            with pytest.raises(sqlite3.IntegrityError, match="immutable"):
                db.execute(f"UPDATE certificates SET {column} = {value} WHERE id = 'c1'")
        db.commit()

        with pytest.raises(RuntimeError, match="contains data"):
            command.downgrade(config, PARENT)
        assert db.execute("SELECT version_num FROM alembic_version").fetchone() == (REVISION,)
        assert db.execute("SELECT balance FROM certificates WHERE id = 'c1'").fetchone() == (400,)
        assert db.execute("SELECT count(*) FROM certificate_operations").fetchone() == (2,)
