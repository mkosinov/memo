"""Payroll migration creates empty version tables and preserves visits."""
import sqlite3

from tests.test_migration_cashboxes import _upgrade


def test_payroll_migration(tmp_path):
    path = tmp_path / "payroll.db"
    _upgrade(path, "917ab785a0d1")
    with sqlite3.connect(path) as db:
        visits_before = db.execute("PRAGMA table_info(visits)").fetchall()
    _upgrade(path, "942ab785a0d2")
    with sqlite3.connect(path) as db:
        assert db.execute("PRAGMA table_info(visits)").fetchall() == visits_before
        assert db.execute("SELECT count(*) FROM payroll_rules").fetchone()[0] == 0
        assert db.execute("SELECT count(*) FROM payroll_versions").fetchone()[0] == 0
        indexes = db.execute("PRAGMA index_list(payroll_versions)").fetchall()
        assert {row[1] for row in indexes} >= {"ux_payroll_draft", "ux_payroll_date"}
